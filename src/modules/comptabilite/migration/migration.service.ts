import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditService } from '../etats-financiers/audit.service';

export interface MigrationEcritureInput {
  numEcritureOrigine?: string;
  dateEcriture: string;
  codeJournal: string;
  libelle: string;
  refPiece?: string;
  lignes: Array<{
    numeroCompte: string;
    libelleCompte?: string;
    libelleLigne?: string;
    montantDebit: number;
    montantCredit: number;
  }>;
}

@Injectable()
export class MigrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * UC-19 : Simulation obligatoire avant import d'une base comptable / FEC historique (EF-074)
   */
  async simulerMigration(
    tenantId: string,
    dto: {
      exerciceId: string;
      exerciceHistoriqueClos: boolean;
      logicielSource?: string;
      ecritures: MigrationEcritureInput[];
    },
    userId: string,
  ) {
    if (!dto.ecritures || !Array.isArray(dto.ecritures) || dto.ecritures.length === 0) {
      throw new BadRequestException('Aucune écriture fournie pour la simulation de migration.');
    }

    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: dto.exerciceId, tenantId },
      include: { periodes: true },
    });
    if (!exercice) {
      throw new NotFoundException('Exercice comptable cible introuvable.');
    }

    const [comptesExistants, journauxExistants] = await Promise.all([
      (this.prisma as any).comptaCompte.findMany({ where: { tenantId } }),
      (this.prisma as any).comptaJournal.findMany({ where: { tenantId } }),
    ]);

    const comptesMap = new Map<string, any>(comptesExistants.map((c: any) => [c.numeroCompte, c]));
    const journauxMap = new Map<string, any>(journauxExistants.map((j: any) => [j.codeJournal.toUpperCase(), j]));

    const job = await (this.prisma as any).comptaJobImportExport.create({
      data: {
        tenantId,
        sens: 'IMPORT',
        typeFlux: 'BASE_COMPLETE',
        statut: 'SIMULE',
        nombreLignesTraitees: dto.ecritures.length,
        nombreAnomalies: 0,
        exerciceHistoriqueDeclare: Boolean(dto.exerciceHistoriqueClos),
        lancePar: userId || 'SYSTEM',
      },
    });

    let nbAnomalies = 0;
    const apercu: any[] = [];

    for (let idx = 0; idx < dto.ecritures.length; idx++) {
      const e = dto.ecritures[idx];
      const anomaliesLigne: string[] = [];

      if (!e.dateEcriture || isNaN(new Date(e.dateEcriture).getTime())) {
        anomaliesLigne.push('Date d’écriture invalide');
      }
      if (!e.codeJournal || !e.codeJournal.trim()) {
        anomaliesLigne.push('Code journal manquant');
      }
      if (!e.lignes || e.lignes.length < 2) {
        anomaliesLigne.push('Moins de 2 lignes comptables');
      } else {
        const totDeb = e.lignes.reduce((s, l) => s + Number(l.montantDebit || 0), 0);
        const totCred = e.lignes.reduce((s, l) => s + Number(l.montantCredit || 0), 0);
        if (Math.abs(totDeb - totCred) > 0.01) {
          anomaliesLigne.push(`Déséquilibre Débit (${totDeb.toFixed(2)}) != Crédit (${totCred.toFixed(2)})`);
        }
        for (const l of e.lignes) {
          const num = String(l.numeroCompte || '').replace(/[\s.-]/g, '');
          if (!num || num.length < 2 || num.length > 13) {
            anomaliesLigne.push(`Numéro de compte invalide: ${l.numeroCompte}`);
          } else if (!comptesMap.has(num)) {
            // Signale que le compte sera créé à l'application si valide
            if (!/^\d+$/.test(num) && !num.startsWith('4')) {
              anomaliesLigne.push(`Compte hors classe 4 alphanumérique: ${num}`);
            }
          }
        }
      }

      const anomalieStr = anomaliesLigne.length > 0 ? anomaliesLigne.join(' ; ') : null;
      if (anomalieStr) nbAnomalies++;

      const journalConnu = journauxMap.has(String(e.codeJournal || '').toUpperCase());

      await (this.prisma as any).comptaImportEcritureLigne.create({
        data: {
          jobId: job.id,
          donneesBrutesJson: { ...e, exerciceId: dto.exerciceId, journalConnu },
          ecritureResultanteJson: anomalieStr ? null : e,
          anomalie: anomalieStr,
          numeroOriginePreserve: e.numEcritureOrigine || null,
        },
      });

      if (idx < 100) {
        apercu.push({
          index: idx + 1,
          dateEcriture: e.dateEcriture,
          codeJournal: e.codeJournal,
          numEcritureOrigine: e.numEcritureOrigine,
          libelle: e.libelle,
          nbLignes: e.lignes?.length || 0,
          anomalie: anomalieStr,
        });
      }
    }

    await (this.prisma as any).comptaJobImportExport.update({
      where: { id: job.id },
      data: { nombreAnomalies: nbAnomalies },
    });

    return {
      jobId: job.id,
      statut: 'SIMULE',
      totalEcritures: dto.ecritures.length,
      ecrituresValides: dto.ecritures.length - nbAnomalies,
      nombreAnomalies: nbAnomalies,
      exerciceHistoriqueClos: Boolean(dto.exerciceHistoriqueClos),
      apercu,
    };
  }

  /**
   * UC-19 : Application définitive d'un job simulé (EF-075, EF-076)
   */
  async appliquerMigration(tenantId: string, jobId: string, userId: string) {
    const job = await (this.prisma as any).comptaJobImportExport.findFirst({
      where: { id: jobId, tenantId },
      include: { lignesEcriture: true },
    });

    if (!job) {
      throw new NotFoundException('Job de migration introuvable.');
    }
    if (job.statut === 'APPLIQUE') {
      throw new BadRequestException('Ce job de migration a déjà été appliqué.');
    }

    const lignesValides = (job.lignesEcriture || []).filter((l: any) => !l.anomalie && l.ecritureResultanteJson);
    if (lignesValides.length === 0) {
      throw new BadRequestException('Aucune écriture valide à importer dans ce job.');
    }

    let nbCreees = 0;

    for (const item of lignesValides) {
      const raw = item.donneesBrutesJson as any;
      const e = item.ecritureResultanteJson as MigrationEcritureInput;
      const exerciceId = raw.exerciceId;
      const dateEcriture = new Date(e.dateEcriture);
      const y = dateEcriture.getFullYear();
      const m = dateEcriture.getMonth() + 1;
      const anneeMois = `${y}-${m < 10 ? '0' + m : m}`;

      const periode = await (this.prisma as any).comptaPeriode.upsert({
        where: { exerciceId_anneeMois: { exerciceId, anneeMois } },
        update: {},
        create: { exerciceId, anneeMois, statut: job.exerciceHistoriqueDeclare ? 'CLOTUREE' : 'OUVERTE' },
      });

      const codeJournal = String(e.codeJournal || 'OD').trim().toUpperCase().slice(0, 5);
      let journal = await (this.prisma as any).comptaJournal.findFirst({
        where: { tenantId, codeJournal },
      });
      if (!journal) {
        journal = await (this.prisma as any).comptaJournal.create({
          data: {
            tenantId,
            codeJournal,
            libelle: `Journal ${codeJournal} (Migration)`,
            typeJournal: codeJournal === 'VE' ? 'VENTES' : codeJournal === 'AC' ? 'ACHATS' : codeJournal === 'BQ' ? 'BANQUE' : codeJournal === 'CA' ? 'CAISSE' : codeJournal === 'AN' ? 'A_NOUVEAUX' : 'OD',
            creePar: userId,
          },
        });
      }

      const lignesCreation: any[] = [];
      for (let i = 0; i < e.lignes.length; i++) {
        const l = e.lignes[i];
        const num = String(l.numeroCompte).replace(/[\s.-]/g, '').slice(0, 13);
        let compte = await (this.prisma as any).comptaCompte.findFirst({
          where: { tenantId, numeroCompte: num },
        });
        if (!compte) {
          const cls = parseInt(num.charAt(0), 10);
          compte = await (this.prisma as any).comptaCompte.create({
            data: {
              tenantId,
              numeroCompte: num,
              libelle: (l.libelleCompte || `Compte ${num}`).slice(0, 255),
              classe: !isNaN(cls) && cls >= 1 && cls <= 9 ? cls : 4,
              statut: 'ACTIF',
              mouvemente: Boolean(job.exerciceHistoriqueDeclare),
              creePar: userId,
            },
          });
        }
        lignesCreation.push({
          ordre: i + 1,
          compteId: compte.id,
          libelleLigne: (l.libelleLigne || e.libelle || 'Import historique').slice(0, 255),
          montantDebit: Number(l.montantDebit || 0),
          montantCredit: Number(l.montantCredit || 0),
        });
      }

      // EF-075 / EF-076 : Si exercice clos déclaré, statut VALIDEE et préservation du numEcriture d'origine
      const statut = job.exerciceHistoriqueDeclare ? 'VALIDEE' : 'BROUILLON';
      await (this.prisma as any).comptaEcriture.create({
        data: {
          tenantId,
          exerciceId,
          periodeId: periode.id,
          journalId: journal.id,
          numEcriture: statut === 'VALIDEE' ? item.numeroOriginePreserve || `MIG-${y}-${String(nbCreees + 1).padStart(5, '0')}` : null,
          dateEcriture,
          refPiece: e.refPiece?.slice(0, 50) || null,
          datePiece: dateEcriture,
          libelle: (e.libelle || 'Écriture migrée').slice(0, 255),
          statut,
          origine: 'IMPORT_HISTORIQUE',
          saisiPar: userId || 'MIGRATION',
          creePar: userId || 'MIGRATION',
          lignes: { create: lignesCreation },
        },
      });
      nbCreees++;
    }

    await (this.prisma as any).comptaJobImportExport.update({
      where: { id: jobId },
      data: {
        statut: 'APPLIQUE',
        appliquePar: userId,
        appliqueLe: new Date(),
      },
    });

    await this.auditService.tracer(tenantId, 'MIGRATION', 'APPLICATION_MIGRATION_BASE', userId || 'SYSTEM', {
      entiteType: 'ComptaJobImportExport',
      entiteId: jobId,
      detailsJson: { nbCreees, exerciceHistoriqueDeclare: job.exerciceHistoriqueDeclare },
    }).catch(() => {});

    return {
      success: true,
      jobId,
      nbCreees,
      message: `${nbCreees} écriture(s) importée(s) avec succès (${job.exerciceHistoriqueDeclare ? 'VALIDEE - historique clos' : 'BROUILLON'}).`,
    };
  }

  async listJobs(tenantId: string) {
    return (this.prisma as any).comptaJobImportExport.findMany({
      where: { tenantId },
      orderBy: { lanceLe: 'desc' },
      take: 30,
    });
  }

  /**
   * EF-077 : Export complet et portable de la base comptable du tenant
   */
  async exporterBaseComplete(tenantId: string, exerciceId?: string) {
    const [comptes, auxiliaires, journaux, exercices, ecritures] = await Promise.all([
      (this.prisma as any).comptaCompte.findMany({ where: { tenantId }, orderBy: { numeroCompte: 'asc' } }),
      (this.prisma as any).comptaCompteAuxiliaire.findMany({ where: { tenantId }, orderBy: { numeroAuxiliaire: 'asc' } }),
      (this.prisma as any).comptaJournal.findMany({ where: { tenantId }, orderBy: { codeJournal: 'asc' } }),
      (this.prisma as any).comptaExercice.findMany({
        where: { tenantId, ...(exerciceId ? { id: exerciceId } : {}) },
        include: { periodes: true },
        orderBy: { dateDebut: 'asc' },
      }),
      (this.prisma as any).comptaEcriture.findMany({
        where: { tenantId, ...(exerciceId ? { exerciceId } : {}) },
        include: {
          journal: { select: { codeJournal: true, libelle: true } },
          lignes: { include: { compte: { select: { numeroCompte: true, libelle: true } } }, orderBy: { ordre: 'asc' } },
        },
        orderBy: [{ dateEcriture: 'asc' }, { numEcriture: 'asc' }],
      }),
    ]);

    return {
      exportDate: new Date().toISOString(),
      referentiel: 'SYSCOHADA',
      perimetre: exerciceId ? 'EXERCICE_UNIQUE' : 'BASE_COMPLETE',
      comptes,
      auxiliaires,
      journaux,
      exercices,
      ecritures,
    };
  }
}
