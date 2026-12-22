import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

const round2 = (value: number): number => {
  const rounded =
    (Math.sign(value) * Math.round((Math.abs(value) + Number.EPSILON) * 100)) / 100;
  return rounded === 0 ? 0 : rounded;
};

@Injectable()
export class RestitutionsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * UC-08 : Grand Livre des comptes
   * Uniquement les écritures VALIDEE (EF-034).
   * Calcul du solde progressif avec à-nouveaux (EF-035).
   * Optimisation : select strict minimal (groupBy inadapté car chaque ligne chronologique est requise).
   */
  async getGrandLivre(
    tenantId: string,
    filters: {
      exerciceId?: string;
      compteId?: string;
      compteNumero?: string;
      dateDebut?: string;
      dateFin?: string;
      avecAuxiliaires?: boolean;
    },
  ) {
    const whereLigne: any = {
      ecriture: {
        tenantId,
        statut: 'VALIDEE',
      },
    };

    if (filters.exerciceId) {
      whereLigne.ecriture.exerciceId = filters.exerciceId;
    }
    if (filters.dateDebut || filters.dateFin) {
      whereLigne.ecriture.dateEcriture = {};
      if (filters.dateDebut) {
        whereLigne.ecriture.dateEcriture.gte = new Date(filters.dateDebut);
      }
      if (filters.dateFin) {
        whereLigne.ecriture.dateEcriture.lte = new Date(filters.dateFin);
      }
    }
    if (filters.compteId) {
      whereLigne.compteId = filters.compteId;
    } else if (filters.compteNumero) {
      whereLigne.compte = { numeroCompte: filters.compteNumero };
    }

    // Récupérer uniquement les colonnes strictement nécessaires (évite les jointures complètes lourdes)
    const lignes = await (this.prisma as any).comptaEcritureLigne.findMany({
      where: whereLigne,
      select: {
        id: true,
        compteId: true,
        montantDebit: true,
        montantCredit: true,
        libelleLigne: true,
        compte: {
          select: {
            numeroCompte: true,
            libelle: true,
            classe: true,
          },
        },
        compteAuxiliaire: {
          select: {
            id: true,
            numeroAuxiliaire: true,
            libelle: true,
          },
        },
        lettrage: {
          select: {
            codeLettre: true,
          },
        },
        ecriture: {
          select: {
            dateEcriture: true,
            numEcriture: true,
            refPiece: true,
            libelle: true,
            journal: {
              select: {
                codeJournal: true,
                libelle: true,
              },
            },
          },
        },
      },
      orderBy: [
        { ecriture: { dateEcriture: 'asc' } },
        { ecriture: { numEcriture: 'asc' } },
        { ordre: 'asc' },
      ],
    });

    // Regrouper par compte
    const grandLivreParCompte: Record<string, any> = {};

    for (const l of lignes) {
      const cId = l.compteId;
      if (!grandLivreParCompte[cId]) {
        grandLivreParCompte[cId] = {
          compteId: cId,
          numeroCompte: l.compte?.numeroCompte || '',
          intituleCompte: l.compte?.libelle || '',
          classe: l.compte?.classe,
          soldeInitial: 0,
          totalDebit: 0,
          totalCredit: 0,
          soldeFinal: 0,
          lignes: [],
        };
      }

      const debit = Number(l.montantDebit || 0);
      const credit = Number(l.montantCredit || 0);
      grandLivreParCompte[cId].totalDebit = round2(
        grandLivreParCompte[cId].totalDebit + debit,
      );
      grandLivreParCompte[cId].totalCredit = round2(
        grandLivreParCompte[cId].totalCredit + credit,
      );

      // Calcul progressif du solde pour ce compte
      const soldeProgressif = round2(
        grandLivreParCompte[cId].totalDebit - grandLivreParCompte[cId].totalCredit,
      );

      grandLivreParCompte[cId].lignes.push({
        id: l.id,
        dateEcriture: l.ecriture.dateEcriture,
        numEcriture: l.ecriture.numEcriture,
        journalCode: l.ecriture.journal.codeJournal,
        journalLibelle: l.ecriture.journal.libelle,
        pieceRef: l.ecriture.refPiece,
        libelle: l.libelleLigne || l.ecriture.libelle,
        debit,
        credit,
        soldeProgressif,
        lettrageCode: l.lettrage?.codeLettre,
        compteAuxiliaire: l.compteAuxiliaire
          ? {
              id: l.compteAuxiliaire.id,
              code: l.compteAuxiliaire.numeroAuxiliaire,
              intitule: l.compteAuxiliaire.libelle,
            }
          : null,
      });
    }

    // Calcul final pour chaque compte
    const result = Object.values(grandLivreParCompte).map((compteData: any) => {
      compteData.soldeFinal = round2(compteData.totalDebit - compteData.totalCredit);
      return compteData;
    });

    // Tri par numéro de compte SYSCOHADA
    result.sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte));

    return result;
  }

  /**
   * UC-09 : Balance Générale 6 colonnes
   * Solde Initial (Débit/Crédit), Mouvements (Débit/Crédit), Solde Final (Débit/Crédit)
   * Équilibre de contrôle (EF-037)
   * Optimisation : agrégation SQL via groupBy en parallèle (A_NOUVEAUX vs Mouvements)
   * + chargement sélectif des seuls comptes actifs mouvementés.
   */
  async getBalanceGenerale(
    tenantId: string,
    filters: {
      exerciceId: string;
      periodeId?: string;
      dateDebut?: string;
      dateFin?: string;
    },
  ) {
    if (!filters.exerciceId) {
      throw new NotFoundException('exerciceId est obligatoire pour la balance.');
    }

    const baseEcritureWhere: any = {
      tenantId,
      exerciceId: filters.exerciceId,
      statut: 'VALIDEE',
    };

    if (filters.periodeId) {
      baseEcritureWhere.periodeId = filters.periodeId;
    }
    if (filters.dateDebut || filters.dateFin) {
      baseEcritureWhere.dateEcriture = {};
      if (filters.dateDebut) {
        baseEcritureWhere.dateEcriture.gte = new Date(filters.dateDebut);
      }
      if (filters.dateFin) {
        baseEcritureWhere.dateEcriture.lte = new Date(filters.dateFin);
      }
    }

    // Agrégation SQL directe en parallèle : À-Nouveaux vs Mouvements de l'exercice
    const [anGroups, mouvGroups] = await Promise.all([
      (this.prisma as any).comptaEcritureLigne.groupBy({
        by: ['compteId'],
        where: {
          ecriture: {
            ...baseEcritureWhere,
            journal: { typeJournal: 'A_NOUVEAUX' },
          },
        },
        _sum: {
          montantDebit: true,
          montantCredit: true,
        },
      }),
      (this.prisma as any).comptaEcritureLigne.groupBy({
        by: ['compteId'],
        where: {
          ecriture: {
            ...baseEcritureWhere,
            journal: { typeJournal: { not: 'A_NOUVEAUX' } },
          },
        },
        _sum: {
          montantDebit: true,
          montantCredit: true,
        },
      }),
    ]);

    const aggregats: Record<
      string,
      { debit: number; credit: number; anDebit: number; anCredit: number }
    > = {};

    for (const g of anGroups || []) {
      const cId = g.compteId;
      if (!aggregats[cId]) {
        aggregats[cId] = { debit: 0, credit: 0, anDebit: 0, anCredit: 0 };
      }
      aggregats[cId].anDebit = round2(Number(g._sum?.montantDebit || 0));
      aggregats[cId].anCredit = round2(Number(g._sum?.montantCredit || 0));
    }

    for (const g of mouvGroups || []) {
      const cId = g.compteId;
      if (!aggregats[cId]) {
        aggregats[cId] = { debit: 0, credit: 0, anDebit: 0, anCredit: 0 };
      }
      aggregats[cId].debit = round2(Number(g._sum?.montantDebit || 0));
      aggregats[cId].credit = round2(Number(g._sum?.montantCredit || 0));
    }

    const movedCompteIds = Object.keys(aggregats);

    const totaux = {
      soldeInitialDebit: 0,
      soldeInitialCredit: 0,
      mouvementsDebit: 0,
      mouvementsCredit: 0,
      soldeFinalDebit: 0,
      soldeFinalCredit: 0,
    };

    if (movedCompteIds.length === 0) {
      return {
        exerciceId: filters.exerciceId,
        periodeId: filters.periodeId || null,
        estEquilibree: true,
        totaux,
        lignes: [],
      };
    }

    // Ne charger que les comptes actifs réellement mouvementés (évite de charger ~1 800 comptes inutiles)
    const comptes = await (this.prisma as any).comptaCompte.findMany({
      where: {
        tenantId,
        statut: 'ACTIF',
        id: { in: movedCompteIds },
      },
      select: {
        id: true,
        numeroCompte: true,
        libelle: true,
        classe: true,
      },
      orderBy: { numeroCompte: 'asc' },
    });

    const lignesBalance: any[] = [];

    for (const c of comptes) {
      const agg = aggregats[c.id] || { debit: 0, credit: 0, anDebit: 0, anCredit: 0 };
      const hasMovement =
        agg.debit > 0 || agg.credit > 0 || agg.anDebit > 0 || agg.anCredit > 0;

      if (!hasMovement) continue;

      const diffInitial = round2(agg.anDebit - agg.anCredit);
      const soldeInitDeb = diffInitial > 0 ? diffInitial : 0;
      const soldeInitCred = diffInitial < 0 ? Math.abs(diffInitial) : 0;

      const mouvDeb = agg.debit;
      const mouvCred = agg.credit;

      const soldeNet = round2(diffInitial + mouvDeb - mouvCred);
      const soldeFinDeb = soldeNet > 0 ? soldeNet : 0;
      const soldeFinCred = soldeNet < 0 ? Math.abs(soldeNet) : 0;

      totaux.soldeInitialDebit = round2(totaux.soldeInitialDebit + soldeInitDeb);
      totaux.soldeInitialCredit = round2(totaux.soldeInitialCredit + soldeInitCred);
      totaux.mouvementsDebit = round2(totaux.mouvementsDebit + mouvDeb);
      totaux.mouvementsCredit = round2(totaux.mouvementsCredit + mouvCred);
      totaux.soldeFinalDebit = round2(totaux.soldeFinalDebit + soldeFinDeb);
      totaux.soldeFinalCredit = round2(totaux.soldeFinalCredit + soldeFinCred);

      lignesBalance.push({
        compteId: c.id,
        numero: c.numeroCompte,
        intitule: c.libelle,
        classe: c.classe,
        soldeInitialDebit: soldeInitDeb,
        soldeInitialCredit: soldeInitCred,
        mouvementsDebit: mouvDeb,
        mouvementsCredit: mouvCred,
        soldeFinalDebit: soldeFinDeb,
        soldeFinalCredit: soldeFinCred,
      });
    }

    const estEquilibree =
      Math.abs(totaux.mouvementsDebit - totaux.mouvementsCredit) < 0.01 &&
      Math.abs(totaux.soldeFinalDebit - totaux.soldeFinalCredit) < 0.01;

    return {
      exerciceId: filters.exerciceId,
      periodeId: filters.periodeId || null,
      estEquilibree,
      totaux,
      lignes: lignesBalance,
    };
  }

  /**
   * UC-09 : Balance Auxiliaire (Comptes de tiers classe 4)
   * Optimisation : agrégation SQL via groupBy par (compteAuxiliaireId, compteId)
   * + chargement parallèle sélectif des référentiels auxiliaires et collectifs.
   */
  async getBalanceAuxiliaire(
    tenantId: string,
    filters: {
      exerciceId: string;
      compteCollectifId?: string;
    },
  ) {
    const where: any = {
      compte: { tenantId, classe: 4 },
      compteAuxiliaireId: { not: null },
      ecriture: {
        tenantId,
        exerciceId: filters.exerciceId,
        statut: 'VALIDEE',
      },
    };

    if (filters.compteCollectifId) {
      where.compteId = filters.compteCollectifId;
    }

    const grouped = await (this.prisma as any).comptaEcritureLigne.groupBy({
      by: ['compteAuxiliaireId', 'compteId'],
      where,
      _sum: {
        montantDebit: true,
        montantCredit: true,
      },
    });

    if (!grouped || grouped.length === 0) {
      return [];
    }

    const auxIds = Array.from(
      new Set(grouped.map((g: any) => g.compteAuxiliaireId).filter(Boolean)),
    ) as string[];
    const compteIds = Array.from(
      new Set(grouped.map((g: any) => g.compteId).filter(Boolean)),
    ) as string[];

    const [auxList, comptesList] = await Promise.all([
      (this.prisma as any).comptaCompteAuxiliaire.findMany({
        where: { tenantId, id: { in: auxIds } },
        select: {
          id: true,
          numeroAuxiliaire: true,
          libelle: true,
        },
      }),
      (this.prisma as any).comptaCompte.findMany({
        where: { tenantId, id: { in: compteIds } },
        select: {
          id: true,
          numeroCompte: true,
          libelle: true,
        },
      }),
    ]);

    const auxById = new Map<string, any>(auxList.map((a: any) => [a.id, a]));
    const compteById = new Map<string, any>(comptesList.map((c: any) => [c.id, c]));

    const auxMap: Record<string, any> = {};

    for (const g of grouped) {
      const auxId = g.compteAuxiliaireId;
      if (!auxId) continue;
      const auxInfo = auxById.get(auxId);
      const compteInfo = compteById.get(g.compteId);

      if (!auxMap[auxId]) {
        auxMap[auxId] = {
          compteAuxiliaireId: auxId,
          codeAuxiliaire: auxInfo?.numeroAuxiliaire || '',
          intituleAuxiliaire: auxInfo?.libelle || '',
          compteCollectifNumero: compteInfo?.numeroCompte || '',
          compteCollectifIntitule: compteInfo?.libelle || '',
          totalDebit: 0,
          totalCredit: 0,
          soldeDebit: 0,
          soldeCredit: 0,
        };
      }

      const d = Number(g._sum?.montantDebit || 0);
      const c = Number(g._sum?.montantCredit || 0);
      auxMap[auxId].totalDebit = round2(auxMap[auxId].totalDebit + d);
      auxMap[auxId].totalCredit = round2(auxMap[auxId].totalCredit + c);
    }

    const result = Object.values(auxMap).map((item: any) => {
      const solde = round2(item.totalDebit - item.totalCredit);
      item.soldeDebit = solde > 0 ? solde : 0;
      item.soldeCredit = solde < 0 ? Math.abs(solde) : 0;
      return item;
    });

    result.sort((a, b) => (a.codeAuxiliaire || '').localeCompare(b.codeAuxiliaire || ''));
    return result;
  }
}
