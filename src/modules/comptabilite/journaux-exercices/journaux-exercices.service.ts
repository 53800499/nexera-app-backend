import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditService } from '../etats-financiers/audit.service';
import { FecService } from '../etats-financiers/fec.service';
import {
  ClotureExerciceDto,
  CreateExerciceDto,
  CreateJournalDto,
  ReouvertureExerciceDto,
  UpdateJournalDto,
} from '../dto/compta.dto';

@Injectable()
export class JournauxExercicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly fecService: FecService,
  ) {}

  // ---------------- JOURNAUX ----------------

  async listJournaux(tenantId: string) {
    if (!tenantId) return [];
    return (this.prisma as any).comptaJournal.findMany({
      where: { tenantId },
      include: { compteTresorerie: true },
      orderBy: { codeJournal: 'asc' },
    });
  }

  async createJournal(tenantId: string, dto: CreateJournalDto, userId: string) {
    const codeJournal = (dto.codeJournal || '').trim().toUpperCase();
    const typeJournal = (dto.typeJournal === 'OPERATIONS_DIVERSES' ? 'OD' : dto.typeJournal) as any;

    const existant = await (this.prisma as any).comptaJournal.findUnique({
      where: {
        tenantId_codeJournal: {
          tenantId,
          codeJournal,
        },
      },
    });

    if (existant) {
      throw new ConflictException(`Le journal ${codeJournal} existe déjà.`);
    }

    return (this.prisma as any).comptaJournal.create({
      data: {
        tenantId,
        codeJournal,
        libelle: dto.libelle,
        typeJournal,
        compteTresorerieId: dto.compteTresorerieId || null,
        moduleSourceDefaut: dto.moduleSourceDefaut || null,
        creePar: userId,
      },
      include: { compteTresorerie: true },
    });
  }

  async updateJournal(tenantId: string, id: string, dto: UpdateJournalDto, userId: string) {
    const journal = await (this.prisma as any).comptaJournal.findFirst({
      where: { id, tenantId },
    });
    if (!journal) {
      throw new NotFoundException('Journal comptable introuvable.');
    }

    let nextCodeJournal: string | undefined;
    if (dto.codeJournal !== undefined) {
      nextCodeJournal = dto.codeJournal.trim().toUpperCase();
      if (!nextCodeJournal) {
        throw new BadRequestException('Le code du journal est requis.');
      }
      if (nextCodeJournal !== journal.codeJournal) {
        const existant = await (this.prisma as any).comptaJournal.findUnique({
          where: {
            tenantId_codeJournal: {
              tenantId,
              codeJournal: nextCodeJournal,
            },
          },
        });
        if (existant && existant.id !== id) {
          throw new ConflictException(`Le journal ${nextCodeJournal} existe déjà.`);
        }
      }
    }

    const nextTypeJournal =
      dto.typeJournal !== undefined
        ? ((dto.typeJournal === 'OPERATIONS_DIVERSES' ? 'OD' : dto.typeJournal) as any)
        : undefined;

    const updated = await (this.prisma as any).comptaJournal.update({
      where: { id },
      data: {
        ...(nextCodeJournal !== undefined ? { codeJournal: nextCodeJournal } : {}),
        ...(dto.libelle !== undefined && dto.libelle.trim() ? { libelle: dto.libelle.trim() } : {}),
        ...(nextTypeJournal !== undefined ? { typeJournal: nextTypeJournal } : {}),
        ...(dto.compteTresorerieId !== undefined ? { compteTresorerieId: dto.compteTresorerieId || null } : {}),
        ...(dto.moduleSourceDefaut !== undefined ? { moduleSourceDefaut: dto.moduleSourceDefaut || null } : {}),
        modifiePar: userId,
      },
      include: { compteTresorerie: true },
    });

    await this.auditService.tracer(tenantId, 'PARAMETRAGE', 'MODIFICATION_JOURNAL', userId || 'SYSTEM', {
      entiteType: 'ComptaJournal',
      entiteId: id,
      detailsJson: {
        ancienCodeJournal: journal.codeJournal,
        codeJournal: updated.codeJournal,
        libelle: updated.libelle,
        typeJournal: updated.typeJournal,
        compteTresorerieId: updated.compteTresorerieId,
      },
    }).catch(() => {});

    return updated;
  }

  // ---------------- EXERCICES & PÉRIODES ----------------

  private formatPeriode(p: any) {
    if (!p) return p;
    let numeroPeriode = p.numeroPeriode;
    let libelle = p.libelle;
    let dateDebut = p.dateDebut;
    let dateFin = p.dateFin;

    if (p.anneeMois) {
      const parts = String(p.anneeMois).split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (!isNaN(y) && !isNaN(m)) {
        if (!numeroPeriode) numeroPeriode = m;
        const moisNoms = [
          'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
          'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre',
        ];
        if (!libelle) {
          libelle = `${moisNoms[m - 1] || 'Mois ' + m} ${y}`;
        }
        if (!dateDebut) {
          const mm = m < 10 ? `0${m}` : `${m}`;
          dateDebut = `${y}-${mm}-01`;
        }
        if (!dateFin) {
          const lastDay = new Date(y, m, 0).getDate();
          const mm = m < 10 ? `0${m}` : `${m}`;
          const dd = lastDay < 10 ? `0${lastDay}` : `${lastDay}`;
          dateFin = `${y}-${mm}-${dd}`;
        }
      }
    }

    return {
      ...p,
      numeroPeriode: numeroPeriode ?? 1,
      libelle: libelle ?? (p.anneeMois ? `Période ${p.anneeMois}` : 'Période 1'),
      dateDebut: dateDebut ? (typeof dateDebut === 'string' ? dateDebut : new Date(dateDebut).toISOString().substring(0, 10)) : '',
      dateFin: dateFin ? (typeof dateFin === 'string' ? dateFin : new Date(dateFin).toISOString().substring(0, 10)) : '',
    };
  }

  private formatExercice(ex: any) {
    if (!ex) return ex;
    return {
      ...ex,
      annee: ex.annee ?? (ex.dateDebut ? new Date(ex.dateDebut).getFullYear() : new Date().getFullYear()),
      periodes: Array.isArray(ex.periodes) ? ex.periodes.map((p: any) => this.formatPeriode(p)) : ex.periodes,
    };
  }

  async listExercices(tenantId: string) {
    if (!tenantId) return [];
    const list = await (this.prisma as any).comptaExercice.findMany({
      where: { tenantId },
      include: {
        periodes: { orderBy: { anneeMois: 'asc' } },
        reouvertures: { orderBy: { dateReouverture: 'desc' } },
      },
      orderBy: { dateDebut: 'desc' },
    });
    return list.map((e: any) => this.formatExercice(e));
  }

  async getExerciceActif(tenantId: string) {
    if (!tenantId) return null;
    let ex = await (this.prisma as any).comptaExercice.findFirst({
      where: { tenantId, statut: 'OUVERT' },
      include: {
        periodes: { orderBy: { anneeMois: 'asc' } },
      },
    });

    if (!ex) {
      ex = await (this.prisma as any).comptaExercice.findFirst({
        where: { tenantId },
        include: {
          periodes: { orderBy: { anneeMois: 'asc' } },
        },
        orderBy: { dateDebut: 'desc' },
      });
    }

    return this.formatExercice(ex);
  }

  async createExercice(tenantId: string, dto: CreateExerciceDto, userId: string) {
    const dDebut = new Date(dto.dateDebut);
    const dFin = new Date(dto.dateFin);

    if (dFin <= dDebut) {
      throw new BadRequestException('La date de fin doit être postérieure à la date de début.');
    }

    // EF-049 : Un seul exercice au statut OUVERT à la fois
    const exerciceOuvert = await (this.prisma as any).comptaExercice.findFirst({
      where: { tenantId, statut: 'OUVERT' },
    });
    if (exerciceOuvert) {
      throw new BadRequestException(
        'Règle EF-049 : Un exercice comptable est déjà OUVERT. Veuillez le clôturer avant d’ouvrir un nouvel exercice.',
      );
    }

    const ex = await (this.prisma as any).comptaExercice.create({
      data: {
        tenantId,
        dateDebut: dDebut,
        dateFin: dFin,
        statut: 'OUVERT',
        systemeComptable: dto.systemeComptable || 'SN',
        systemeForceManuellement: dto.systemeForceManuellement || false,
        creePar: userId,
      },
    });

    // Générer les périodes mensuelles automatiquement
    const current = new Date(dDebut);
    while (current <= dFin) {
      const y = current.getFullYear();
      const m = current.getMonth() + 1;
      const anneeMois = `${y}-${m < 10 ? '0' + m : m}`;

      await (this.prisma as any).comptaPeriode.upsert({
        where: {
          exerciceId_anneeMois: {
            exerciceId: ex.id,
            anneeMois,
          },
        },
        update: {},
        create: {
          exerciceId: ex.id,
          anneeMois,
          statut: 'OUVERTE',
        },
      });

      current.setMonth(current.getMonth() + 1);
    }

    // EF-051 : Reprise automatique des soldes de bilan (À Nouveaux) du dernier exercice clôturé/archivé
    const exercicePrecedent = await (this.prisma as any).comptaExercice.findFirst({
      where: {
        tenantId,
        id: { not: ex.id },
        dateFin: { lt: dDebut },
        statut: { in: ['CLOTURE', 'ARCHIVE'] },
      },
      orderBy: { dateFin: 'desc' },
    });
    if (exercicePrecedent) {
      await this.genererANouveaux(tenantId, exercicePrecedent.id, ex.id, userId).catch(() => {});
    }

    const created = await (this.prisma as any).comptaExercice.findUnique({
      where: { id: ex.id },
      include: { periodes: { orderBy: { anneeMois: 'asc' } } },
    });
    return this.formatExercice(created);
  }

  /**
   * EF-051 / EF-071 : Générer les écritures À Nouveaux (journal AN, libellé REPORT)
   */
  async genererANouveaux(
    tenantId: string,
    exercicePrecedentId: string,
    exerciceCibleId: string,
    userId: string,
  ) {
    const [exPrec, exCible] = await Promise.all([
      (this.prisma as any).comptaExercice.findFirst({ where: { id: exercicePrecedentId, tenantId } }),
      (this.prisma as any).comptaExercice.findFirst({
        where: { id: exerciceCibleId, tenantId },
        include: { periodes: { orderBy: { anneeMois: 'asc' } } },
      }),
    ]);

    if (!exPrec || !exCible) {
      throw new NotFoundException('Exercice source ou cible introuvable pour les à-nouveaux.');
    }

    if (exCible.statut === 'ARCHIVE') {
      throw new ForbiddenException('Impossible de générer des à-nouveaux sur un exercice archivé.');
    }

    // Assurer l'existence du journal système AN
    let journalAn = await (this.prisma as any).comptaJournal.findFirst({
      where: { tenantId, typeJournal: 'A_NOUVEAUX' },
    });
    if (!journalAn) {
      journalAn = await (this.prisma as any).comptaJournal.create({
        data: {
          tenantId,
          codeJournal: 'AN',
          libelle: 'Journal des À-Nouveaux',
          typeJournal: 'A_NOUVEAUX',
          journalSysteme: true,
          creePar: userId,
        },
      });
    }

    // Éviter la duplication si un REPORT existe déjà
    const dejaPresent = await (this.prisma as any).comptaEcriture.findFirst({
      where: {
        tenantId,
        exerciceId: exCible.id,
        journalId: journalAn.id,
        libelle: 'REPORT',
      },
    });
    if (dejaPresent) {
      return { alreadyExists: true, ecritureId: dejaPresent.id, message: 'Écriture À-Nouveaux REPORT déjà générée.' };
    }

    const premierePeriode = exCible.periodes?.[0];
    if (!premierePeriode) {
      throw new BadRequestException('Aucune période disponible sur l’exercice cible.');
    }

    const lignes = await (this.prisma as any).comptaEcritureLigne.findMany({
      where: {
        ecriture: {
          tenantId,
          exerciceId: exPrec.id,
          statut: 'VALIDEE',
        },
      },
      include: { compte: true },
    });

    if (lignes.length === 0) {
      return { skipped: true, message: 'Aucune écriture validée sur l’exercice précédent.' };
    }

    // Agréger les soldes de bilan (classes 1 à 5) et le résultat (classes 6 & 7)
    const soldesBilan = new Map<string, { compteId: string; net: number }>();
    let totalCharges = 0;
    let totalProduits = 0;

    for (const l of lignes) {
      const cls = l.compte?.classe;
      const deb = Number(l.montantDebit || 0);
      const cred = Number(l.montantCredit || 0);
      if (cls >= 1 && cls <= 5) {
        const cur = soldesBilan.get(l.compteId) || { compteId: l.compteId, net: 0 };
        cur.net += deb - cred;
        soldesBilan.set(l.compteId, cur);
      } else if (cls === 6) {
        totalCharges += deb - cred;
      } else if (cls === 7) {
        totalProduits += cred - deb;
      }
    }

    const resultatNet = totalProduits - totalCharges;
    if (Math.abs(resultatNet) > 0.01) {
      const numResultat = resultatNet >= 0 ? '131' : '139';
      let compteRes = await (this.prisma as any).comptaCompte.findFirst({
        where: { tenantId, numeroCompte: { startsWith: numResultat } },
      });
      if (!compteRes) {
        compteRes = await (this.prisma as any).comptaCompte.create({
          data: {
            tenantId,
            numeroCompte: numResultat,
            libelle: resultatNet >= 0 ? 'Résultat net : Bénéfice' : 'Résultat net : Perte',
            classe: 1,
            statut: 'ACTIF',
            creePar: userId,
          },
        });
      }
      const curRes = soldesBilan.get(compteRes.id) || { compteId: compteRes.id, net: 0 };
      // Bénéfice -> créditeur (négatif en net débiteur), Perte -> débiteur (positif)
      curRes.net -= resultatNet;
      soldesBilan.set(compteRes.id, curRes);
    }

    const lignesReport: any[] = [];
    let ordre = 1;
    for (const entry of soldesBilan.values()) {
      if (Math.abs(entry.net) < 0.01) continue;
      lignesReport.push({
        ordre: ordre++,
        compteId: entry.compteId,
        libelleLigne: 'REPORT',
        montantDebit: entry.net > 0 ? Math.round(entry.net * 100) / 100 : 0,
        montantCredit: entry.net < 0 ? Math.round(Math.abs(entry.net) * 100) / 100 : 0,
      });
    }

    if (lignesReport.length < 2) {
      return { skipped: true, message: 'Soldes de bilan nuls : aucune écriture REPORT nécessaire.' };
    }

    const annee = new Date(exCible.dateDebut).getFullYear();
    const numEcriture = `${journalAn.codeJournal}-${annee}-00001`;

    const createdReport = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId,
        exerciceId: exCible.id,
        periodeId: premierePeriode.id,
        journalId: journalAn.id,
        numEcriture,
        dateEcriture: exCible.dateDebut,
        refPiece: `AN-${annee}`,
        datePiece: exCible.dateDebut,
        libelle: 'REPORT',
        statut: 'VALIDEE',
        origine: 'MANUELLE',
        saisiPar: userId || 'SYSTEM',
        creePar: userId || 'SYSTEM',
        lignes: { create: lignesReport },
      },
    });

    await this.auditService.tracer(tenantId, 'CLOTURE', 'GENERATION_A_NOUVEAUX', userId || 'SYSTEM', {
      entiteType: 'ComptaEcriture',
      entiteId: createdReport.id,
      detailsJson: { numEcriture, nbLignes: lignesReport.length, exercicePrecedentId },
    }).catch(() => {});

    return {
      ecritureId: createdReport.id,
      numEcriture,
      nbLignes: lignesReport.length,
      message: `Écriture À-Nouveaux « REPORT » (${numEcriture}) générée avec ${lignesReport.length} ligne(s).`,
    };
  }

  async cloturerPeriode(tenantId: string, periodeId: string, userId: string) {
    const periode = await (this.prisma as any).comptaPeriode.findUnique({
      where: { id: periodeId },
      include: { exercice: true },
    });

    if (!periode || periode.exercice.tenantId !== tenantId) {
      throw new NotFoundException('Période comptable introuvable.');
    }

    if (periode.statut === 'CLOTUREE') {
      throw new BadRequestException('Cette période est déjà clôturée.');
    }

    // EF-048 : Clôture séquentielle des périodes antérieures de l'exercice
    const periodesPrecedentesOuvertes = await (this.prisma as any).comptaPeriode.count({
      where: {
        exerciceId: periode.exerciceId,
        anneeMois: { lt: periode.anneeMois },
        statut: 'OUVERTE',
      },
    });
    if (periodesPrecedentesOuvertes > 0) {
      throw new BadRequestException(
        `Règle EF-048 : Clôture séquentielle requise. Veuillez d'abord clôturer les ${periodesPrecedentesOuvertes} période(s) antérieure(s).`,
      );
    }

    // Vérifier s'il reste des écritures en BROUILLON dans cette période
    const brouillons = await (this.prisma as any).comptaEcriture.count({
      where: {
        periodeId,
        statut: { in: ['BROUILLON', 'EN_ATTENTE_VALIDATION'] },
      },
    });

    if (brouillons > 0) {
      throw new BadRequestException(
        `Impossible de clôturer la période : ${brouillons} écriture(s) sont encore en brouillon ou en attente de validation.`,
      );
    }

    const updated = await (this.prisma as any).comptaPeriode.update({
      where: { id: periodeId },
      data: {
        statut: 'CLOTUREE',
        dateCloture: new Date(),
        cloturePar: userId,
      },
    });

    await this.auditService.tracer(tenantId, 'CLOTURE', 'CLOTURE_PERIODE', userId || 'SYSTEM', {
      entiteType: 'ComptaPeriode',
      entiteId: periodeId,
      detailsJson: { anneeMois: periode.anneeMois, exerciceId: periode.exerciceId },
    }).catch(() => {});

    return this.formatPeriode(updated);
  }

  async cloturerExercice(tenantId: string, exerciceId: string, dto: ClotureExerciceDto, userId: string) {
    const ex = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
      include: { periodes: true },
    });

    if (!ex) {
      throw new NotFoundException('Exercice comptable introuvable.');
    }

    if (ex.statut === 'CLOTURE' || ex.statut === 'ARCHIVE') {
      throw new BadRequestException('Cet exercice est déjà clôturé.');
    }

    // Toutes les périodes doivent être clôturées
    const periodesOuvertes = ex.periodes.filter((p: any) => p.statut === 'OUVERTE');
    if (periodesOuvertes.length > 0) {
      throw new BadRequestException(
        `Impossible de clôturer l'exercice : ${periodesOuvertes.length} période(s) sont encore ouvertes.`,
      );
    }

    // Contrôle d'équilibre global de la balance (EF-037) et calcul du résultat net (7 - 6)
    const lignes = await (this.prisma as any).comptaEcritureLigne.findMany({
      where: {
        ecriture: {
          exerciceId,
          statut: 'VALIDEE',
        },
      },
      include: { compte: true },
    });

    let totalBalanceDebit = 0;
    let totalBalanceCredit = 0;
    let totalCharges = 0; // Classe 6
    let totalProduits = 0; // Classe 7

    for (const l of lignes) {
      const deb = Number(l.montantDebit || 0);
      const cred = Number(l.montantCredit || 0);
      totalBalanceDebit += deb;
      totalBalanceCredit += cred;
      if (l.compte?.classe === 6) {
        totalCharges += deb - cred;
      } else if (l.compte?.classe === 7) {
        totalProduits += cred - deb;
      }
    }

    if (Math.abs(totalBalanceDebit - totalBalanceCredit) > 0.01) {
      throw new BadRequestException(
        `Règle EF-037 : Impossible de clôturer l'exercice, la balance générale est déséquilibrée (Débit=${totalBalanceDebit.toFixed(2)}, Crédit=${totalBalanceCredit.toFixed(2)}).`,
      );
    }

    const resultatCalcule =
      dto.resultatNet !== undefined ? dto.resultatNet : totalProduits - totalCharges;

    const updated = await (this.prisma as any).comptaExercice.update({
      where: { id: exerciceId },
      data: {
        statut: 'CLOTURE',
        dateCloture: new Date(),
        resultatNet: resultatCalcule,
        modifiePar: userId,
      },
      include: {
        periodes: { orderBy: { anneeMois: 'asc' } },
        reouvertures: { orderBy: { dateReouverture: 'desc' } },
      },
    });

    await this.auditService.tracer(tenantId, 'CLOTURE', 'CLOTURE_EXERCICE', userId || 'SYSTEM', {
      entiteType: 'ComptaExercice',
      entiteId: exerciceId,
      detailsJson: { resultatNet: resultatCalcule },
    }).catch(() => {});

    return this.formatExercice(updated);
  }

  /**
   * UC-13 : Rouvrir un exercice clôturé pour régularisation (encadré par motif)
   */
  async rouvrirExercice(tenantId: string, exerciceId: string, dto: ReouvertureExerciceDto, userId: string) {
    const ex = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
    });

    if (!ex) {
      throw new NotFoundException('Exercice comptable introuvable.');
    }

    if (ex.statut === 'ARCHIVE') {
      throw new ForbiddenException(
        'Règle EF-014 : Un exercice archivé définitivement ne peut plus jamais être rouvert.',
      );
    }

    if (ex.statut !== 'CLOTURE') {
      throw new BadRequestException('Seul un exercice clôturé peut être rouvert pour régularisation.');
    }

    const periodeCible = await (this.prisma as any).comptaPeriode.findFirst({
      where: { id: dto.periodeId, exerciceId },
    });
    if (!periodeCible) {
      throw new NotFoundException('La période ciblée n’appartient pas à cet exercice.');
    }

    // Trace dans compta_reouverture_exercice
    await (this.prisma as any).comptaReouvertureExercice.create({
      data: {
        exerciceId,
        periodeId: dto.periodeId,
        motif: dto.motif,
        autorisePar: userId,
        dateReouverture: new Date(),
      },
    });

    // Rouvrir temporairement la période ciblée
    await (this.prisma as any).comptaPeriode.update({
      where: { id: dto.periodeId },
      data: { statut: 'OUVERTE', dateCloture: null, cloturePar: null },
    });

    // Passer l'exercice en EN_CLOTURE
    const updated = await (this.prisma as any).comptaExercice.update({
      where: { id: exerciceId },
      data: {
        statut: 'EN_CLOTURE',
        modifiePar: userId,
      },
      include: {
        periodes: { orderBy: { anneeMois: 'asc' } },
        reouvertures: { orderBy: { dateReouverture: 'desc' } },
      },
    });

    await this.auditService.tracer(tenantId, 'CLOTURE', 'REOUVERTURE_EXERCICE', userId || 'SYSTEM', {
      entiteType: 'ComptaExercice',
      entiteId: exerciceId,
      detailsJson: { periodeId: dto.periodeId, motif: dto.motif },
    }).catch(() => {});

    return this.formatExercice(updated);
  }

  /**
   * UC-14 : Archiver définitivement un exercice
   */
  async archiverExercice(tenantId: string, exerciceId: string, userId: string) {
    const ex = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
    });

    if (!ex) {
      throw new NotFoundException('Exercice introuvable.');
    }

    if (ex.statut !== 'CLOTURE') {
      throw new BadRequestException('Un exercice doit être clôturé avant d’être archivé définitivement.');
    }

    // Calcul de l'empreinte SHA-256 de scellement
    const ecritures = await (this.prisma as any).comptaEcriture.findMany({
      where: { exerciceId, statut: 'VALIDEE' },
      include: { lignes: { orderBy: { ordre: 'asc' } } },
      orderBy: { numEcriture: 'asc' },
    });

    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify(ecritures))
      .digest('hex');

    // EF-073 : Génération et scellement automatique du FEC définitif à l'archivage
    let fecHash = hash;
    if (ecritures.length > 0) {
      const fecRes = await this.fecService
        .genererFec(tenantId, exerciceId, { format: 'TXT_TAB', motifGeneration: 'ARCHIVAGE' }, userId || 'SYSTEM')
        .catch(() => null);
      if (fecRes?.empreinteSha256) {
        fecHash = fecRes.empreinteSha256;
      }
    }

    const updated = await (this.prisma as any).comptaExercice.update({
      where: { id: exerciceId },
      data: {
        statut: 'ARCHIVE',
        dateArchivage: new Date(),
        fecHashArchivage: fecHash,
        modifiePar: userId,
      },
      include: {
        periodes: { orderBy: { anneeMois: 'asc' } },
      },
    });

    await this.auditService.tracer(tenantId, 'ARCHIVAGE', 'ARCHIVAGE_EXERCICE', userId || 'SYSTEM', {
      entiteType: 'ComptaExercice',
      entiteId: exerciceId,
      detailsJson: { fecHashArchivage: fecHash, nbEcrituresScellees: ecritures.length },
    }).catch(() => {});

    return this.formatExercice(updated);
  }
}
