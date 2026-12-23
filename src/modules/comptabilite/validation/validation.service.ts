import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditService } from '../etats-financiers/audit.service';
import { ComptaReverseSyncService } from '../moteur-regles/compta-reverse-sync.service';
import { ValidationDecisionDto, ValidationLotDto } from '../dto/compta.dto';

@Injectable()
export class ValidationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly reverseSyncService: ComptaReverseSyncService,
  ) {}

  /**
   * UC-07 : Valider ou rejeter une écriture
   * Règle EF-028 / §2.4 : Le valideur doit être STRICTEMENT DISTINCT du saisisseur, quel que soit son rôle.
   * Règle EF-033 : Aucune validation si la période est clôturée (hors réouverture EN_CLOTURE).
   */
  async deciderEcriture(
    tenantId: string,
    ecritureId: string,
    dto: ValidationDecisionDto,
    userId: string,
    lotValidationId?: string,
    _isSuperviseurOrAdmin?: boolean,
  ) {
    const ecriture = await (this.prisma as any).comptaEcriture.findFirst({
      where: { id: ecritureId, tenantId },
      include: {
        journal: true,
        exercice: true,
        periode: true,
        lignes: true,
      },
    });

    if (!ecriture) {
      throw new NotFoundException('Écriture comptable introuvable.');
    }

    if (ecriture.statut === 'VALIDEE') {
      throw new BadRequestException('Cette écriture est déjà validée.');
    }

    if (ecriture.statut === 'ANNULEE') {
      throw new BadRequestException('Une écriture annulée ne peut pas être validée.');
    }

    // EF-033 : Blocage si période clôturée (sauf exercice temporairement en réouverture EN_CLOTURE)
    if (ecriture.periode?.statut === 'CLOTUREE' && ecriture.exercice?.statut !== 'EN_CLOTURE') {
      throw new ForbiddenException(
        `Règle EF-033 : Impossible de valider/rejeter une écriture sur la période clôturée ${ecriture.periode.anneeMois}.`,
      );
    }

    // Séparation stricte des tâches EF-028 / §2.4 (quel que soit le rôle)
    if (dto.decision === 'VALIDEE' && userId && ecriture.saisiPar === userId) {
      throw new ForbiddenException(
        'Règle de séparation des tâches EF-028 : Le valideur d’une écriture doit être distinct de son saisisseur, quel que soit son rôle.',
      );
    }

    if (dto.decision === 'REJETEE') {
      if (!dto.motifRejet || !dto.motifRejet.trim()) {
        throw new BadRequestException('Règle EF-029 : Le motif de rejet est obligatoire.');
      }

      await (this.prisma as any).comptaValidationHistorique.create({
        data: {
          ecritureId,
          decision: 'REJETEE',
          motifRejet: dto.motifRejet.trim(),
          decidePar: userId,
          lotValidationId,
        },
      });

      const rejected = await (this.prisma as any).comptaEcriture.update({
        where: { id: ecritureId },
        data: { statut: 'REJETEE', modifiePar: userId },
      });

      await this.auditService.tracer(tenantId, 'VALIDATION', 'REJET_ECRITURE', userId || 'SYSTEM', {
        entiteType: 'ComptaEcriture',
        entiteId: ecritureId,
        detailsJson: { motifRejet: dto.motifRejet.trim(), lotValidationId },
      }).catch(() => {});

      return rejected;
    }

    // Contrôles d'équilibre EF-011 / EF-012 avant validation définitive
    const lignes = ecriture.lignes || [];
    if (lignes.length < 2) {
      throw new BadRequestException(
        'Règle EF-012 : Une écriture doit comporter au moins 2 lignes pour être validée.',
      );
    }

    const totalDebit = lignes.reduce((s: number, l: any) => s + Number(l.montantDebit || 0), 0);
    const totalCredit = lignes.reduce((s: number, l: any) => s + Number(l.montantCredit || 0), 0);
    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      throw new BadRequestException(
        `Règle EF-011 : Écriture déséquilibrée (Débit=${totalDebit.toFixed(2)}, Crédit=${totalCredit.toFixed(2)}).`,
      );
    }

    // Bloquer la validation si une ligne pointe vers un compte de regroupement ou inactif
    const actifs = await (this.prisma as any).comptaCompte.findMany({
      where: { tenantId, statut: 'ACTIF' },
      select: { id: true, numeroCompte: true, libelle: true },
    });
    const activeById = new Map<string, any>(actifs.map((a: any) => [a.id, a]));
    const activeNums: string[] = actifs.map((a: any) => String(a.numeroCompte || ''));
    for (const l of lignes) {
      const c = activeById.get(l.compteId);
      if (!c) {
        throw new BadRequestException(
          'Impossible de valider : un compte utilisé est inactif ou supprimé.',
        );
      }
      const num = String(c.numeroCompte || '');
      const hasChild = activeNums.some(
        (other) => other !== num && other.length > num.length && other.startsWith(num),
      );
      if (num.length <= 2 || hasChild) {
        throw new BadRequestException(
          `On ne passe pas une écriture sur le compte de regroupement « ${num} — ${c.libelle} ».`,
        );
      }
    }

    // Décision = VALIDEE
    // 1. Attribution du numéro séquentiel définitif (format: [CODE_JOURNAL]-[ANNEE]-[NUM_SEQ_5_DIGITS])
    const annee = new Date(ecriture.dateEcriture).getFullYear();
    const countValideesJournal = await (this.prisma as any).comptaEcriture.count({
      where: {
        tenantId,
        journalId: ecriture.journalId,
        exerciceId: ecriture.exerciceId,
        statut: 'VALIDEE',
      },
    });

    const seq = String(countValideesJournal + 1).padStart(5, '0');
    const numEcriture = `${ecriture.journal.codeJournal}-${annee}-${seq}`;

    // 2. Mettre à jour l'écriture
    const updated = await (this.prisma as any).comptaEcriture.update({
      where: { id: ecritureId },
      data: {
        statut: 'VALIDEE',
        numEcriture,
        modifiePar: userId,
      },
      include: {
        lignes: { include: { compte: true, compteAuxiliaire: true } },
        journal: true,
      },
    });

    // 3. Marquer les comptes comme mouvementés (EF-004)
    const compteIds = [...new Set(ecriture.lignes.map((l: any) => l.compteId))];
    await (this.prisma as any).comptaCompte.updateMany({
      where: { id: { in: compteIds } },
      data: { mouvemente: true },
    });

    // 4. Trace dans l'historique de validation (EF-030)
    await (this.prisma as any).comptaValidationHistorique.create({
      data: {
        ecritureId,
        decision: 'VALIDEE',
        decidePar: userId,
        lotValidationId,
      },
    });

    // 5. Trace dans le journal d'audit (UC-20)
    await this.auditService.tracer(tenantId, 'VALIDATION', 'VALIDATION_ECRITURE', userId || 'SYSTEM', {
      entiteType: 'ComptaEcriture',
      entiteId: ecritureId,
      detailsJson: { numEcriture, lotValidationId },
    }).catch(() => {});

    // 6. Mettre à jour le cache de solde compta_solde_periodique (EF-036)
    await this.updateSoldesPeriodiques(tenantId, ecriture.periodeId, ecriture.lignes);

    // 7. Synchronisation inverse Comptabilité -> Modules opérationnels (anti-boucle & idempotente)
    const reverseSync = await this.reverseSyncService
      .syncValidatedEcriture(tenantId, updated, userId)
      .catch(() => ({ skipped: true, reason: 'ERROR', syncedModules: [] }));

    return { ...updated, reverseSync };
  }

  async validerLot(tenantId: string, dto: ValidationLotDto, userId: string) {
    const lotId = (crypto as any).randomUUID();
    const results: any[] = [];

    for (const ecritureId of dto.ecritureIds) {
      try {
        const res = await this.deciderEcriture(
          tenantId,
          ecritureId,
          { decision: dto.decision, motifRejet: dto.motif },
          userId,
          lotId,
        );
        results.push({ ecritureId, success: true, numEcriture: res.numEcriture });
      } catch (err: any) {
        results.push({ ecritureId, success: false, error: err.message });
      }
    }

    return { lotId, results };
  }

  private async updateSoldesPeriodiques(tenantId: string, periodeId: string, lignes: any[]) {
    for (const l of lignes) {
      const debit = Number(l.montantDebit || 0);
      const credit = Number(l.montantCredit || 0);

      const existingSolde = await (this.prisma as any).comptaSoldePeriodique.findFirst({
        where: {
          compteId: l.compteId,
          periodeId,
          compteAuxiliaireId: l.compteAuxiliaireId || null,
        },
      });

      if (existingSolde) {
        await (this.prisma as any).comptaSoldePeriodique.update({
          where: { id: existingSolde.id },
          data: {
            totalDebit: Number(existingSolde.totalDebit) + debit,
            totalCredit: Number(existingSolde.totalCredit) + credit,
            soldeCumule: Number(existingSolde.soldeCumule) + debit - credit,
            recalculeLe: new Date(),
          },
        });
      } else {
        await (this.prisma as any).comptaSoldePeriodique.create({
          data: {
            tenantId,
            compteId: l.compteId,
            compteAuxiliaireId: l.compteAuxiliaireId || null,
            periodeId,
            totalDebit: debit,
            totalCredit: credit,
            soldeCumule: debit - credit,
            recalculeLe: new Date(),
          },
        });
      }
    }
  }
}
