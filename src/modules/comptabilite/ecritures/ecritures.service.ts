import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditService } from '../etats-financiers/audit.service';
import { CreateEcritureDto, CreateModeleSaisieDto, UtiliserModeleSaisieDto, ContrepasserEcritureDto } from '../dto/compta.dto';

@Injectable()
export class EcrituresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private async assertComptesImputables(tenantId: string, compteIds: string[]) {
    const uniqueIds = [...new Set(compteIds.filter(Boolean))];
    if (uniqueIds.length === 0) return;

    const actifs = await (this.prisma as any).comptaCompte.findMany({
      where: { tenantId, statut: 'ACTIF' },
      select: { id: true, numeroCompte: true, libelle: true },
    });
    const byId = new Map<string, any>(actifs.map((a: any) => [a.id, a]));
    const activeNums: string[] = actifs.map((a: any) => String(a.numeroCompte || ''));

    for (const id of uniqueIds) {
      const compte = byId.get(id);
      if (!compte) {
        throw new BadRequestException(
          'Un compte sélectionné est introuvable ou inactif dans votre plan comptable.',
        );
      }
      const num = String(compte.numeroCompte || '');
      const hasChild = activeNums.some(
        (other) => other !== num && other.length > num.length && other.startsWith(num),
      );
      if (num.length <= 2 || hasChild) {
        throw new BadRequestException(
          `On ne passe pas une écriture sur le compte de regroupement « ${num} — ${compte.libelle} ». Veuillez utiliser un compte imputable (sous-compte).`,
        );
      }
    }
  }

  private sanitizeReadableLibelle(text?: string | null): string {
    if (!text) return '';
    const eventMap: Record<string, string> = {
      'payment.recorded': 'Encaissement règlement client',
      'payment.received': 'Encaissement règlement client',
      'payment.cancelled': 'Annulation règlement client',
      'invoice.issued': 'Facture client émise',
      'credit_note.issued': 'Avoir client émis',
      'invoice.cancelled': 'Annulation facture client',
      'payroll.cycle.validated': 'Validation cycle de paie',
      'rh.payroll.cycle_validated': 'Validation cycle de paie',
      'expense_report.approved': 'Note de frais approuvée',
      'ndf.report_approved': 'Note de frais approuvée',
      'ndf.expense_approved': 'Note de frais approuvée',
      'stock.inventory_closed': 'Clôture inventaire stock',
      'stock.valuation_updated': 'Valorisation des stocks',
      'stock.valuation_computed': 'Valorisation des stocks',
      'fiscalite.tva.liquidee': 'Liquidation de la TVA',
      'fiscalite.tva.payee': 'Règlement de la TVA',
      'fiscalite.is.valide': 'Validation impôt sur les sociétés',
      'fiscalite.is.acompte_paye': 'Acompte impôt sur les sociétés',
    };

    let out = String(text).trim();
    for (const [rawEvt, label] of Object.entries(eventMap)) {
      const re = new RegExp(`\\b${rawEvt.replace('.', '\\.')}\\b`, 'gi');
      out = out.replace(re, label);
    }
    out = out.replace(
      /\s*[-—]?\s*([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      (_, shortHex) => ` (réf. ${shortHex.toUpperCase()})`,
    );
    return out.replace(/\s+/g, ' ').trim();
  }

  private async enrichContrepassationMeta(tenantId: string, list: any[]) {
    if (!list || list.length === 0) return list;

    const extournes = await (this.prisma as any).comptaEcriture.findMany({
      where: {
        tenantId,
        OR: [
          { refPiece: { startsWith: 'EXT-' } },
          { libelle: { startsWith: 'Contre-passation', mode: 'insensitive' } },
          { libelle: { startsWith: 'Extourne', mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        numEcriture: true,
        refPiece: true,
        libelle: true,
        statut: true,
      },
    });

    const auditContres = await (this.prisma as any).comptaJournalAudit
      .findMany({
        where: { tenantId, action: 'CONTREPASSATION_ECRITURE' },
        select: { entiteId: true, detailsJson: true },
      })
      .catch(() => []);

    const origToExt = new Map<string, any>();
    const origNumToExt = new Map<string, any>();

    for (const ext of extournes) {
      if (ext.statut === 'REJETEE' || ext.statut === 'ANNULEE') continue;
      if (ext.refPiece && ext.refPiece.startsWith('EXT-')) {
        const origRef = ext.refPiece.slice(4).trim();
        if (origRef) origNumToExt.set(origRef, ext);
      }
    }

    for (const a of auditContres) {
      const origId = a.detailsJson?.ecritureOrigineId;
      const ext = extournes.find((ex: any) => ex.id === a.entiteId);
      if (origId && ext && ext.statut !== 'REJETEE' && ext.statut !== 'ANNULEE') {
        origToExt.set(origId, ext);
      }
    }

    return list.map((e) => {
      const isExtourne = Boolean(
        e.refPiece?.startsWith('EXT-') ||
          /^(Contre-passation|Extourne)\b/i.test(e.libelle || ''),
      );
      const ext = origToExt.get(e.id) || (e.numEcriture ? origNumToExt.get(e.numEcriture) : undefined);
      const estContrePassee = Boolean(ext && ext.statut === 'VALIDEE');
      const contrepassationEnCours = Boolean(
        ext && (ext.statut === 'BROUILLON' || ext.statut === 'EN_ATTENTE_VALIDATION'),
      );
      const extourneDeNum = isExtourne && e.refPiece?.startsWith('EXT-')
        ? e.refPiece.slice(4)
        : null;

      let statutMetier: string = e.statut;
      if (estContrePassee) {
        statutMetier = 'CONTRE_PASSEE';
      } else if (contrepassationEnCours) {
        statutMetier = 'CONTREPASSATION_EN_COURS';
      } else if (isExtourne) {
        statutMetier = `EXTOURNE_${e.statut}`;
      }

      return {
        ...e,
        estExtourne: isExtourne,
        estContrePassee,
        contrepassationEnCours,
        extourneParNum: ext?.numEcriture || (ext ? 'En attente de numéro' : null),
        extourneDeNum,
        statutMetier,
      };
    });
  }

  private async enrichAuteursMeta(tenantId: string, list: any[]) {
    if (!list || list.length === 0) return list;

    const rawIds = new Set<string>();
    for (const e of list) {
      if (e.saisiPar) rawIds.add(String(e.saisiPar));
      if (e.creePar) rawIds.add(String(e.creePar));
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const candidateIds = Array.from(rawIds).filter((v) => uuidRegex.test(v));

    const userMap = new Map<string, string>();
    if (candidateIds.length > 0) {
      const [users, collabs] = await Promise.all([
        (this.prisma as any).user
          ?.findMany({
            where: { id: { in: candidateIds } },
            select: { id: true, firstName: true, lastName: true, email: true },
          })
          .catch(() => []) ?? [],
        (this.prisma as any).cabinetCollaborateur
          ?.findMany({
            where: { userId: { in: candidateIds } },
            select: { userId: true, nomPrenoms: true, email: true },
          })
          .catch(() => []) ?? [],
      ]);

      for (const u of users || []) {
        const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim();
        userMap.set(u.id, fullName || u.email || 'Utilisateur');
      }
      for (const c of collabs || []) {
        if (c.userId && !userMap.has(c.userId)) {
          userMap.set(c.userId, `${c.nomPrenoms || c.email || 'Collaborateur'} (Cabinet)`);
        }
      }
    }

    const resolveName = (val?: string | null, origine?: string | null) => {
      if (!val) return origine && origine !== 'MANUELLE' ? 'Système (Automatique)' : 'Utilisateur interne';
      const str = String(val).trim();
      const upper = str.toUpperCase();
      if (upper === 'SYSTEM' || upper === 'AUTO' || upper.startsWith('AUTO_') || str === tenantId) {
        return 'Système (Automatique)';
      }
      if (userMap.has(str)) return userMap.get(str)!;
      if (uuidRegex.test(str)) {
        return origine && origine !== 'MANUELLE' ? 'Système (Automatique)' : 'Utilisateur interne';
      }
      return str;
    };

    return list.map((e) => ({
      ...e,
      saisiParNom: resolveName(e.saisiPar || e.creePar, e.origine),
    }));
  }

  async listEcritures(
    tenantId: string,
    filters: {
      journalId?: string;
      exerciceId?: string;
      periodeId?: string;
      statut?: string;
      search?: string;
      dateDebut?: string;
      dateFin?: string;
    },
  ) {
    if (!tenantId) return [];
    const isSpecialFilter =
      filters.statut === 'CONTRE_PASSEE' || filters.statut === 'EXTOURNE';

    const list = await (this.prisma as any).comptaEcriture.findMany({
      where: {
        tenantId,
        ...(filters.journalId ? { journalId: filters.journalId } : {}),
        ...(filters.exerciceId ? { exerciceId: filters.exerciceId } : {}),
        ...(filters.periodeId ? { periodeId: filters.periodeId } : {}),
        ...(filters.statut && !isSpecialFilter ? { statut: filters.statut } : {}),
        ...(filters.dateDebut || filters.dateFin
          ? {
              dateEcriture: {
                ...(filters.dateDebut ? { gte: new Date(filters.dateDebut) } : {}),
                ...(filters.dateFin ? { lte: new Date(filters.dateFin) } : {}),
              },
            }
          : {}),
        ...(filters.search
          ? {
              OR: [
                { libelle: { contains: filters.search, mode: 'insensitive' } },
                { numEcriture: { contains: filters.search, mode: 'insensitive' } },
                { refPiece: { contains: filters.search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: {
        journal: true,
        exercice: true,
        periode: true,
        lignes: {
          include: {
            compte: true,
            compteAuxiliaire: true,
          },
          orderBy: { ordre: 'asc' },
        },
      },
      orderBy: [{ dateEcriture: 'desc' }, { creeLe: 'desc' }],
    });

    const enriched = await this.enrichAuteursMeta(
      tenantId,
      await this.enrichContrepassationMeta(tenantId, list),
    );
    if (filters.statut === 'CONTRE_PASSEE') {
      return enriched.filter((e) => e.estContrePassee || e.contrepassationEnCours);
    }
    if (filters.statut === 'EXTOURNE') {
      return enriched.filter((e) => e.estExtourne);
    }
    return enriched;
  }

  async getEcritureById(tenantId: string, id: string) {
    const ecriture = await (this.prisma as any).comptaEcriture.findFirst({
      where: { id, tenantId },
      include: {
        journal: true,
        exercice: true,
        periode: true,
        lignes: {
          include: {
            compte: true,
            compteAuxiliaire: true,
            lettrage: true,
          },
          orderBy: { ordre: 'asc' },
        },
        piecesJointes: true,
        validations: { orderBy: { decideLe: 'desc' } },
      },
    });

    if (!ecriture) {
      throw new NotFoundException('Écriture comptable introuvable.');
    }

    const [enriched] = await this.enrichContrepassationMeta(tenantId, [ecriture]);
    return enriched;
  }

  async createEcriture(tenantId: string, dto: CreateEcritureDto, userId: string) {
    const dateEcriture = new Date(dto.dateEcriture);

    // 1. Trouver l'exercice et la période correspondants
    let exercice: any = null;
    if (dto.exerciceId) {
      exercice = await (this.prisma as any).comptaExercice.findFirst({
        where: { id: dto.exerciceId, tenantId },
      });
    }
    if (!exercice) {
      exercice = await (this.prisma as any).comptaExercice.findFirst({
        where: {
          tenantId,
          dateDebut: { lte: dateEcriture },
          dateFin: { gte: dateEcriture },
        },
      });
    }

    if (!exercice) {
      throw new BadRequestException(
        `Aucun exercice comptable n’est défini pour la date du ${dto.dateEcriture}.`,
      );
    }

    if (exercice.statut === 'ARCHIVE') {
      throw new ForbiddenException('Impossible de saisir une écriture sur un exercice archivé.');
    }

    const y = dateEcriture.getFullYear();
    const m = dateEcriture.getMonth() + 1;
    const anneeMois = `${y}-${m < 10 ? '0' + m : m}`;

    let periode: any = null;
    if (dto.periodeId) {
      periode = await (this.prisma as any).comptaPeriode.findFirst({
        where: { id: dto.periodeId, exerciceId: exercice.id },
      });
    }
    if (!periode) {
      periode = await (this.prisma as any).comptaPeriode.findUnique({
        where: {
          exerciceId_anneeMois: {
            exerciceId: exercice.id,
            anneeMois,
          },
        },
      });
    }

    if (!periode) {
      throw new BadRequestException(`Période ${anneeMois} introuvable pour cet exercice.`);
    }

    if (periode.statut === 'CLOTUREE' && exercice.statut !== 'EN_CLOTURE') {
      throw new ForbiddenException(`La période ${anneeMois} est clôturée. Saisie interdite.`);
    }

    // 2. Contrôle d'équilibre Débit = Crédit sur les lignes renseignées
    const lignesValides = (dto.lignes || []).filter(
      (l) =>
        l.compteId &&
        l.compteId.trim().length > 0 &&
        (Number(l.montantDebit || 0) > 0 || Number(l.montantCredit || 0) > 0),
    );

    if (lignesValides.length < 2) {
      throw new BadRequestException(
        'Une écriture comptable doit comporter au moins 2 lignes renseignées avec un compte valide.',
      );
    }

    let totalDebit = 0;
    let totalCredit = 0;
    for (const l of lignesValides) {
      totalDebit += Number(l.montantDebit || 0);
      totalCredit += Number(l.montantCredit || 0);
    }

    const diff = Math.abs(totalDebit - totalCredit);
    if (diff > 0.01) {
      throw new BadRequestException(
        `Écriture déséquilibrée : Total Débit (${totalDebit.toFixed(2)}) != Total Crédit (${totalCredit.toFixed(2)}). Écart : ${diff.toFixed(2)}`,
      );
    }

    await this.assertComptesImputables(
      tenantId,
      lignesValides.map((l) => l.compteId),
    );

    const statutInitial = dto.soumettreValidation ? 'EN_ATTENTE_VALIDATION' : 'BROUILLON';
    const refPiece = dto.refPiece ?? dto.pieceRef ?? null;
    const auteurId = userId || 'SYSTEM';

    const created = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId,
        exerciceId: exercice.id,
        periodeId: periode.id,
        journalId: dto.journalId,
        dateEcriture,
        refPiece,
        datePiece: dto.datePiece ? new Date(dto.datePiece) : null,
        libelle: dto.libelle,
        statut: statutInitial,
        origine: dto.origine || 'MANUELLE',
        saisiPar: auteurId,
        creePar: auteurId,
        lignes: {
          create: lignesValides.map((l, idx) => ({
            ordre: idx + 1,
            compteId: l.compteId,
            compteAuxiliaireId: l.compteAuxiliaireId || null,
            libelleLigne: l.libelleLigne || dto.libelle,
            montantDebit: Number(l.montantDebit || 0),
            montantCredit: Number(l.montantCredit || 0),
            codeDevise: l.codeDevise || 'XOF',
            sectionAnalytiqueId: l.sectionAnalytiqueId || null,
          })),
        },
      },
      include: {
        lignes: {
          include: { compte: true, compteAuxiliaire: true },
        },
        journal: true,
      },
    });

    await this.auditService.tracer(tenantId, 'ECRITURES', 'CREATION_ECRITURE', auteurId, {
      entiteType: 'ComptaEcriture',
      entiteId: created.id,
      detailsJson: { libelle: dto.libelle, statut: statutInitial, nbLignes: lignesValides.length },
    }).catch(() => {});

    return created;
  }

  async updateEcriture(tenantId: string, id: string, dto: Partial<CreateEcritureDto>, userId: string) {
    const ecriture = await this.getEcritureById(tenantId, id);

    if (ecriture.statut === 'VALIDEE') {
      throw new ForbiddenException(
        'Règle d’intangibilité OHADA : Une écriture validée ne peut plus être modifiée.',
      );
    }

    // Supprimer les anciennes lignes et recréer si de nouvelles lignes sont fournies
    if (dto.lignes && dto.lignes.length > 0) {
      const lignesValides = dto.lignes.filter(
        (l) =>
          l.compteId &&
          l.compteId.trim().length > 0 &&
          (Number(l.montantDebit || 0) > 0 || Number(l.montantCredit || 0) > 0),
      );

      if (lignesValides.length < 2) {
        throw new BadRequestException('Lignes incomplètes ou déséquilibrées (minimum 2 lignes avec compte requises).');
      }

      let totalDebit = 0;
      let totalCredit = 0;
      for (const l of lignesValides) {
        totalDebit += Number(l.montantDebit || 0);
        totalCredit += Number(l.montantCredit || 0);
      }
      if (Math.abs(totalDebit - totalCredit) > 0.01) {
        throw new BadRequestException(
          `Lignes déséquilibrées (Total Débit ${totalDebit.toFixed(2)} ≠ Total Crédit ${totalCredit.toFixed(2)}). Ajustez les montants pour obtenir un écart nul.`,
        );
      }

      await this.assertComptesImputables(
        tenantId,
        lignesValides.map((l) => l.compteId),
      );

      await (this.prisma as any).comptaEcritureLigne.deleteMany({
        where: { ecritureId: id },
      });

      await (this.prisma as any).comptaEcritureLigne.createMany({
        data: lignesValides.map((l, idx) => ({
          ecritureId: id,
          ordre: idx + 1,
          compteId: l.compteId,
          compteAuxiliaireId: l.compteAuxiliaireId || null,
          libelleLigne: l.libelleLigne || dto.libelle || ecriture.libelle,
          montantDebit: Number(l.montantDebit || 0),
          montantCredit: Number(l.montantCredit || 0),
          codeDevise: l.codeDevise || 'XOF',
          sectionAnalytiqueId: l.sectionAnalytiqueId || null,
        })),
      });
    }

    const refPieceValue = dto.refPiece !== undefined ? dto.refPiece : dto.pieceRef;
    const auteurId = userId || 'SYSTEM';

    return (this.prisma as any).comptaEcriture.update({
      where: { id },
      data: {
        ...(dto.libelle ? { libelle: dto.libelle } : {}),
        ...(refPieceValue !== undefined ? { refPiece: refPieceValue } : {}),
        ...(dto.journalId ? { journalId: dto.journalId } : {}),
        ...(dto.dateEcriture ? { dateEcriture: new Date(dto.dateEcriture) } : {}),
        statut: dto.soumettreValidation ? 'EN_ATTENTE_VALIDATION' : 'BROUILLON',
        modifiePar: auteurId,
      },
      include: {
        lignes: { include: { compte: true, compteAuxiliaire: true } },
      },
    });
  }

  async deleteEcriture(tenantId: string, id: string, userId?: string) {
    const ecriture = await this.getEcritureById(tenantId, id);

    if (ecriture.statut === 'VALIDEE') {
      throw new ForbiddenException(
        'Règle d’intangibilité OHADA : Une écriture validée ne peut pas être supprimée. Seule une contre-passation (extourne) est autorisée.',
      );
    }

    await (this.prisma as any).comptaEcriture.delete({
      where: { id },
    });

    await this.auditService.tracer(tenantId, 'ECRITURES', 'SUPPRESSION_BROUILLON', userId || 'USER', {
      entiteType: 'ComptaEcriture',
      entiteId: id,
      detailsJson: { libelle: ecriture.libelle },
    }).catch(() => {});

    return { success: true, message: 'Écriture supprimée avec succès.' };
  }

  async soumettreValidation(tenantId: string, id: string, userId: string) {
    const ecriture = await this.getEcritureById(tenantId, id);

    if (ecriture.statut !== 'BROUILLON' && ecriture.statut !== 'REJETEE') {
      throw new BadRequestException(
        'Seule une écriture en brouillon ou rejetée peut être soumise à validation. Pour une écriture déjà validée, utilisez la contre-passation (extourne).',
      );
    }

    return (this.prisma as any).comptaEcriture.update({
      where: { id },
      data: {
        statut: 'EN_ATTENTE_VALIDATION',
        modifiePar: userId,
      },
      include: {
        lignes: { include: { compte: true, compteAuxiliaire: true } },
      },
    });
  }

  // ---------------- CONTRE-PASSATION / EXTOURNE (EF-015) ----------------

  async contrepasserEcriture(
    tenantId: string,
    id: string,
    dto: ContrepasserEcritureDto,
    userId: string,
  ) {
    const ecriture = await this.getEcritureById(tenantId, id);

    if (ecriture.statut !== 'VALIDEE') {
      throw new BadRequestException(
        'Seule une écriture VALIDEE peut faire l’objet d’une contre-passation (extourne).',
      );
    }

    if (ecriture.estContrePassee || ecriture.contrepassationEnCours) {
      throw new BadRequestException(
        'Cette écriture a déjà fait l’objet d’une contre-passation.',
      );
    }

    const refSource = ecriture.numEcriture || ecriture.refPiece || ecriture.id.slice(0, 8);
    const refExtourne = `EXT-${refSource}`.slice(0, 50);
    const dateStr = dto.dateContrepassation || new Date().toISOString().substring(0, 10);
    const numAffiche = ecriture.numEcriture || refSource;
    const libellePropre = this.sanitizeReadableLibelle(dto.motif || ecriture.libelle);

    const lignesInversees = (ecriture.lignes || []).map((l: any, idx: number) => {
      const lignePropre = this.sanitizeReadableLibelle(l.libelleLigne || ecriture.libelle);
      return {
        ordre: idx + 1,
        compteId: l.compteId,
        compteAuxiliaireId: l.compteAuxiliaireId || undefined,
        libelleLigne: `Contre-passation ${numAffiche} — ${lignePropre}`.slice(0, 255),
        montantDebit: Number(l.montantCredit || 0),
        montantCredit: Number(l.montantDebit || 0),
        codeDevise: l.codeDevise || 'XOF',
        sectionAnalytiqueId: l.sectionAnalytiqueId || undefined,
      };
    });

    const extourne = await this.createEcriture(
      tenantId,
      {
        journalId: ecriture.journalId,
        dateEcriture: dateStr,
        refPiece: refExtourne,
        datePiece: dateStr,
        libelle: `Contre-passation ${numAffiche} — ${libellePropre}`.slice(0, 255),
        origine: 'MANUELLE',
        soumettreValidation: true,
        lignes: lignesInversees,
      },
      userId,
    );

    await this.auditService.tracer(tenantId, 'ECRITURES', 'CONTREPASSATION_ECRITURE', userId || 'SYSTEM', {
      entiteType: 'ComptaEcriture',
      entiteId: extourne.id,
      detailsJson: { ecritureOrigineId: id, numOrigine: ecriture.numEcriture, motif: dto.motif },
    }).catch(() => {});

    return extourne;
  }

  // ---------------- MODÈLES DE SAISIE (UC-05) ----------------

  async listModelesSaisie(tenantId: string) {
    return (this.prisma as any).comptaModeleSaisie.findMany({
      where: { tenantId, actif: true },
      include: {
        journalDefaut: true,
        lignes: {
          include: { compte: true },
          orderBy: { ordre: 'asc' },
        },
      },
      orderBy: { libelle: 'asc' },
    });
  }

  async createModeleSaisie(tenantId: string, dto: CreateModeleSaisieDto, userId: string) {
    if (!dto.lignes || dto.lignes.length < 2) {
      throw new BadRequestException('Un modèle de saisie doit comporter au moins 2 lignes.');
    }

    await this.assertComptesImputables(
      tenantId,
      dto.lignes.map((l) => l.compteId),
    );

    // EF-018 : vérifier l'équilibre si toutes les lignes sont à montant fixe
    const hasVariable = dto.lignes.some((l) => l.montantVariable || !l.montantFixe);
    if (!hasVariable) {
      const totD = dto.lignes
        .filter((l) => l.sens === 'D')
        .reduce((s, l) => s + Number(l.montantFixe || 0), 0);
      const totC = dto.lignes
        .filter((l) => l.sens === 'C')
        .reduce((s, l) => s + Number(l.montantFixe || 0), 0);
      if (Math.abs(totD - totC) > 0.01) {
        throw new BadRequestException(
          `Règle EF-018 : Le modèle à montants fixes est déséquilibré (Débit=${totD}, Crédit=${totC}).`,
        );
      }
    }

    const created = await (this.prisma as any).comptaModeleSaisie.create({
      data: {
        tenantId,
        libelle: dto.libelle,
        journalDefautId: dto.journalDefautId || null,
        periodicite: dto.periodicite || 'AUCUNE',
        actif: true,
        creePar: userId,
        lignes: {
          create: dto.lignes.map((l, idx) => ({
            ordre: l.ordre || idx + 1,
            compteId: l.compteId,
            libelleType: l.libelleType || dto.libelle,
            sens: l.sens,
            montantFixe: l.montantFixe ?? null,
            montantVariable: Boolean(l.montantVariable),
          })),
        },
      },
      include: {
        journalDefaut: true,
        lignes: { include: { compte: true }, orderBy: { ordre: 'asc' } },
      },
    });

    await this.auditService.tracer(tenantId, 'ECRITURES', 'CREATION_MODELE_SAISIE', userId || 'SYSTEM', {
      entiteType: 'ComptaModeleSaisie',
      entiteId: created.id,
      detailsJson: { libelle: dto.libelle },
    }).catch(() => {});

    return created;
  }

  async deleteModeleSaisie(tenantId: string, id: string) {
    const modele = await (this.prisma as any).comptaModeleSaisie.findFirst({
      where: { id, tenantId },
    });
    if (!modele) {
      throw new NotFoundException('Modèle de saisie introuvable.');
    }
    await (this.prisma as any).comptaModeleSaisie.delete({ where: { id } });
    return { success: true };
  }

  async genererDepuisModele(
    tenantId: string,
    modeleId: string,
    dto: UtiliserModeleSaisieDto,
    userId: string,
  ) {
    const modele = await (this.prisma as any).comptaModeleSaisie.findFirst({
      where: { id: modeleId, tenantId, actif: true },
      include: { lignes: { orderBy: { ordre: 'asc' } } },
    });
    if (!modele) {
      throw new NotFoundException('Modèle de saisie introuvable.');
    }

    const journalId = dto.journalId || modele.journalDefautId;
    if (!journalId) {
      throw new BadRequestException(
        'Aucun journal cible défini pour ce modèle. Sélectionnez un journal dans le formulaire ou configurez le journal par défaut du modèle.',
      );
    }

    const montantsMap = new Map<number, { montant: number; libelleLigne?: string }>();
    for (const m of dto.montants || []) {
      montantsMap.set(m.ordre, m);
    }

    const lignesDto = modele.lignes.map((l: any) => {
      const custom = montantsMap.get(l.ordre);
      const montant = custom?.montant ?? Number(l.montantFixe || 0);
      return {
        ordre: l.ordre,
        compteId: l.compteId,
        libelleLigne: custom?.libelleLigne || l.libelleType || dto.libelle || modele.libelle,
        montantDebit: l.sens === 'D' ? montant : 0,
        montantCredit: l.sens === 'C' ? montant : 0,
      };
    });

    // EF-017 : Une écriture générée depuis un modèle naît toujours en BROUILLON
    return this.createEcriture(
      tenantId,
      {
        journalId,
        dateEcriture: dto.dateEcriture,
        refPiece: dto.refPiece,
        datePiece: dto.dateEcriture,
        libelle: dto.libelle || modele.libelle,
        origine: 'MODELE',
        soumettreValidation: false,
        lignes: lignesDto,
      },
      userId,
    );
  }
}

