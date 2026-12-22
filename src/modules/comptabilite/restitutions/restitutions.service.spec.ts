import { NotFoundException } from '@nestjs/common';
import { RestitutionsService } from './restitutions.service';

/**
 * Référence historique (ancienne implémentation JS basée sur findMany)
 * utilisée pour prouver l'équivalence stricte des résultats comptables.
 */
function computeLegacyBalanceGenerale(
  comptes: Array<{ id: string; numeroCompte: string; libelle: string; classe: number; statut: string }>,
  lignes: Array<{
    compteId: string;
    montantDebit: number;
    montantCredit: number;
    typeJournal: string;
  }>,
  exerciceId: string,
  periodeId?: string,
) {
  const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
  const aggregats: Record<string, { debit: number; credit: number; anDebit: number; anCredit: number }> = {};
  for (const l of lignes) {
    if (!aggregats[l.compteId]) {
      aggregats[l.compteId] = { debit: 0, credit: 0, anDebit: 0, anCredit: 0 };
    }
    if (l.typeJournal === 'A_NOUVEAUX') {
      aggregats[l.compteId].anDebit = r2(aggregats[l.compteId].anDebit + l.montantDebit);
      aggregats[l.compteId].anCredit = r2(aggregats[l.compteId].anCredit + l.montantCredit);
    } else {
      aggregats[l.compteId].debit = r2(aggregats[l.compteId].debit + l.montantDebit);
      aggregats[l.compteId].credit = r2(aggregats[l.compteId].credit + l.montantCredit);
    }
  }

  const lignesBalance: any[] = [];
  const totaux = {
    soldeInitialDebit: 0,
    soldeInitialCredit: 0,
    mouvementsDebit: 0,
    mouvementsCredit: 0,
    soldeFinalDebit: 0,
    soldeFinalCredit: 0,
  };

  for (const c of comptes.filter((x) => x.statut === 'ACTIF').sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte))) {
    const agg = aggregats[c.id] || { debit: 0, credit: 0, anDebit: 0, anCredit: 0 };
    if (!(agg.debit > 0 || agg.credit > 0 || agg.anDebit > 0 || agg.anCredit > 0)) continue;
    const diffInitial = r2(agg.anDebit - agg.anCredit);
    const soldeInitDeb = diffInitial > 0 ? diffInitial : 0;
    const soldeInitCred = diffInitial < 0 ? Math.abs(diffInitial) : 0;
    const soldeNet = r2(diffInitial + agg.debit - agg.credit);
    const soldeFinDeb = soldeNet > 0 ? soldeNet : 0;
    const soldeFinCred = soldeNet < 0 ? Math.abs(soldeNet) : 0;

    totaux.soldeInitialDebit = r2(totaux.soldeInitialDebit + soldeInitDeb);
    totaux.soldeInitialCredit = r2(totaux.soldeInitialCredit + soldeInitCred);
    totaux.mouvementsDebit = r2(totaux.mouvementsDebit + agg.debit);
    totaux.mouvementsCredit = r2(totaux.mouvementsCredit + agg.credit);
    totaux.soldeFinalDebit = r2(totaux.soldeFinalDebit + soldeFinDeb);
    totaux.soldeFinalCredit = r2(totaux.soldeFinalCredit + soldeFinCred);

    lignesBalance.push({
      compteId: c.id,
      numero: c.numeroCompte,
      intitule: c.libelle,
      classe: c.classe,
      soldeInitialDebit: soldeInitDeb,
      soldeInitialCredit: soldeInitCred,
      mouvementsDebit: agg.debit,
      mouvementsCredit: agg.credit,
      soldeFinalDebit: soldeFinDeb,
      soldeFinalCredit: soldeFinCred,
    });
  }

  return {
    exerciceId,
    periodeId: periodeId || null,
    estEquilibree:
      Math.abs(totaux.mouvementsDebit - totaux.mouvementsCredit) < 0.01 &&
      Math.abs(totaux.soldeFinalDebit - totaux.soldeFinalCredit) < 0.01,
    totaux,
    lignes: lignesBalance,
  };
}

describe('RestitutionsService (Étape 2 — Non-régression SQL)', () => {
  const TENANT_A = 'tenant-a';
  const TENANT_B = 'tenant-b';
  const EX_2026 = 'ex-2026';

  it('lève NotFoundException si exerciceId est manquant sur getBalanceGenerale', async () => {
    const prismaMock: any = {};
    const service = new RestitutionsService(prismaMock);
    await expect(
      service.getBalanceGenerale(TENANT_A, { exerciceId: '' }),
    ).rejects.toThrow(NotFoundException);
  });

  it('retourne une balance vide équilibrée sans charger les comptes si aucun mouvement', async () => {
    const findManyComptes = jest.fn();
    const groupBy = jest.fn().mockResolvedValue([]);
    const prismaMock: any = {
      comptaEcritureLigne: { groupBy },
      comptaCompte: { findMany: findManyComptes },
    };
    const service = new RestitutionsService(prismaMock);

    const res = await service.getBalanceGenerale(TENANT_A, { exerciceId: EX_2026 });

    expect(res.estEquilibree).toBe(true);
    expect(res.lignes).toEqual([]);
    expect(res.totaux.mouvementsDebit).toBe(0);
    // Vérifie qu'on ne télécharge pas les 1 800 comptes inutilement
    expect(findManyComptes).not.toHaveBeenCalled();
  });

  it('garantit l’égalité comptable stricte (ancienne vs nouvelle) sur 10 000 lignes équilibrées + décimales + multi-tenant', async () => {
    // Générer 120 comptes SYSCOHADA (dont 5 inactifs et 20 non mouvementés)
    const comptes = Array.from({ length: 120 }, (_, i) => ({
      id: `cpt-${i}`,
      tenantId: TENANT_A,
      numeroCompte: `${(i % 7) + 1}${String(i).padStart(4, '0')}`,
      libelle: `Compte test ${i}`,
      classe: (i % 7) + 1,
      statut: i < 115 ? 'ACTIF' : 'INACTIF',
    }));

    // Générer 5 000 écritures équilibrées (10 000 lignes) incluant A_NOUVEAUX + décimales 0.15 / 0.35
    const syntheticLines: Array<{
      tenantId: string;
      exerciceId: string;
      statut: string;
      compteId: string;
      montantDebit: number;
      montantCredit: number;
      typeJournal: string;
    }> = [];

    for (let i = 0; i < 5000; i++) {
      const cDeb = `cpt-${i % 95}`;
      const cCred = `cpt-${(i + 17) % 95}`;
      const amount = Number(((i % 500) + 1 + 0.15).toFixed(2));
      const typeJournal = i < 200 ? 'A_NOUVEAUX' : i % 3 === 0 ? 'VENTES' : 'ACHATS';
      syntheticLines.push(
        {
          tenantId: TENANT_A,
          exerciceId: EX_2026,
          statut: 'VALIDEE',
          compteId: cDeb,
          montantDebit: amount,
          montantCredit: 0,
          typeJournal,
        },
        {
          tenantId: TENANT_A,
          exerciceId: EX_2026,
          statut: 'VALIDEE',
          compteId: cCred,
          montantDebit: 0,
          montantCredit: amount,
          typeJournal,
        },
      );
    }

    // Ajouter du bruit d'un autre tenant et d'écritures BROUILLON qui doivent être exclus
    syntheticLines.push(
      {
        tenantId: TENANT_B,
        exerciceId: EX_2026,
        statut: 'VALIDEE',
        compteId: 'cpt-0',
        montantDebit: 999999,
        montantCredit: 0,
        typeJournal: 'OD',
      },
      {
        tenantId: TENANT_A,
        exerciceId: EX_2026,
        statut: 'BROUILLON',
        compteId: 'cpt-1',
        montantDebit: 888888,
        montantCredit: 0,
        typeJournal: 'OD',
      },
    );

    const eligibleLines = syntheticLines.filter(
      (l) => l.tenantId === TENANT_A && l.exerciceId === EX_2026 && l.statut === 'VALIDEE',
    );

    // Simuler PostgreSQL GROUP BY côté Prisma mock
    const groupByMock = jest.fn().mockImplementation(async ({ where }: any) => {
      const isAn = where.ecriture.journal?.typeJournal === 'A_NOUVEAUX';
      const filtered = syntheticLines.filter((l) => {
        if (l.tenantId !== where.ecriture.tenantId) return false;
        if (l.exerciceId !== where.ecriture.exerciceId) return false;
        if (l.statut !== where.ecriture.statut) return false;
        return isAn ? l.typeJournal === 'A_NOUVEAUX' : l.typeJournal !== 'A_NOUVEAUX';
      });
      const map = new Map<string, { d: number; c: number }>();
      for (const l of filtered) {
        const cur = map.get(l.compteId) || { d: 0, c: 0 };
        cur.d = Math.round((cur.d + l.montantDebit) * 100) / 100;
        cur.c = Math.round((cur.c + l.montantCredit) * 100) / 100;
        map.set(l.compteId, cur);
      }
      return Array.from(map.entries()).map(([compteId, sums]) => ({
        compteId,
        _sum: { montantDebit: sums.d, montantCredit: sums.c },
      }));
    });

    const findManyComptesMock = jest.fn().mockImplementation(async ({ where }: any) => {
      const ids = new Set(where.id.in);
      return comptes
        .filter((c) => c.tenantId === where.tenantId && c.statut === where.statut && ids.has(c.id))
        .sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte));
    });

    const prismaMock: any = {
      comptaEcritureLigne: { groupBy: groupByMock },
      comptaCompte: { findMany: findManyComptesMock },
    };

    const service = new RestitutionsService(prismaMock);

    const legacyResult = computeLegacyBalanceGenerale(comptes, eligibleLines, EX_2026);
    const sqlResult = await service.getBalanceGenerale(TENANT_A, { exerciceId: EX_2026 });

    expect(sqlResult.estEquilibree).toBe(true);
    expect(sqlResult.lignes.length).toBe(95);
    expect(sqlResult).toEqual(legacyResult);
    expect(groupByMock).toHaveBeenCalledTimes(2);
    // Vérifie que seuls les 95 comptes mouvementés sont demandés (et non les 120)
    expect(findManyComptesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_A,
          statut: 'ACTIF',
          id: { in: expect.arrayContaining(['cpt-0']) },
        }),
      }),
    );
  });

  it('agrège exactement getBalanceAuxiliaire par groupBy SQL et trie par codeAuxiliaire', async () => {
    const prismaMock: any = {
      comptaEcritureLigne: {
        groupBy: jest.fn().mockResolvedValue([
          { compteAuxiliaireId: 'aux-2', compteId: 'cpt-411', _sum: { montantDebit: 150.25, montantCredit: 50.10 } },
          { compteAuxiliaireId: 'aux-1', compteId: 'cpt-401', _sum: { montantDebit: 100.0, montantCredit: 300.50 } },
        ]),
      },
      comptaCompteAuxiliaire: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'aux-2', numeroAuxiliaire: 'CLI-002', libelle: 'Client B' },
          { id: 'aux-1', numeroAuxiliaire: 'FRN-001', libelle: 'Fournisseur A' },
        ]),
      },
      comptaCompte: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'cpt-411', numeroCompte: '4111', libelle: 'Clients' },
          { id: 'cpt-401', numeroCompte: '4011', libelle: 'Fournisseurs' },
        ]),
      },
    };

    const service = new RestitutionsService(prismaMock);
    const res = await service.getBalanceAuxiliaire(TENANT_A, { exerciceId: EX_2026 });

    expect(res).toEqual([
      {
        compteAuxiliaireId: 'aux-2',
        codeAuxiliaire: 'CLI-002',
        intituleAuxiliaire: 'Client B',
        compteCollectifNumero: '4111',
        compteCollectifIntitule: 'Clients',
        totalDebit: 150.25,
        totalCredit: 50.1,
        soldeDebit: 100.15,
        soldeCredit: 0,
      },
      {
        compteAuxiliaireId: 'aux-1',
        codeAuxiliaire: 'FRN-001',
        intituleAuxiliaire: 'Fournisseur A',
        compteCollectifNumero: '4011',
        compteCollectifIntitule: 'Fournisseurs',
        totalDebit: 100,
        totalCredit: 300.5,
        soldeDebit: 0,
        soldeCredit: 200.5,
      },
    ]);
  });

  it('calcule exactement les soldes progressifs dans getGrandLivre avec select strict', async () => {
    const findManyMock = jest.fn().mockResolvedValue([
      {
        id: 'l-1',
        compteId: 'cpt-521',
        montantDebit: '100.10',
        montantCredit: '0',
        libelleLigne: 'Encaissement 1',
        compte: { numeroCompte: '5211', libelle: 'Banque BOA', classe: 5 },
        compteAuxiliaire: null,
        lettrage: null,
        ecriture: {
          dateEcriture: new Date('2026-01-10'),
          numEcriture: 'BQ-0001',
          refPiece: 'CHQ-1',
          libelle: 'Encaissement 1',
          journal: { codeJournal: 'BQ', libelle: 'Banque' },
        },
      },
      {
        id: 'l-2',
        compteId: 'cpt-521',
        montantDebit: '200.20',
        montantCredit: '0',
        libelleLigne: 'Encaissement 2',
        compte: { numeroCompte: '5211', libelle: 'Banque BOA', classe: 5 },
        compteAuxiliaire: null,
        lettrage: { codeLettre: 'AA' },
        ecriture: {
          dateEcriture: new Date('2026-01-15'),
          numEcriture: 'BQ-0002',
          refPiece: 'CHQ-2',
          libelle: 'Encaissement 2',
          journal: { codeJournal: 'BQ', libelle: 'Banque' },
        },
      },
    ]);

    const prismaMock: any = {
      comptaEcritureLigne: { findMany: findManyMock },
    };

    const service = new RestitutionsService(prismaMock);
    const res = await service.getGrandLivre(TENANT_A, { exerciceId: EX_2026 });

    expect(res).toHaveLength(1);
    expect(res[0].totalDebit).toBe(300.3);
    expect(res[0].soldeFinal).toBe(300.3);
    expect(res[0].lignes[1].soldeProgressif).toBe(300.3);
    expect(res[0].lignes[1].lettrageCode).toBe('AA');
    // Vérifie qu'un select strict est utilisé (pas d'include complet)
    const callArg = findManyMock.mock.calls[0][0];
    expect(callArg.select).toBeDefined();
    expect(callArg.include).toBeUndefined();
  });

  it('gère exactement les montants à > 2 décimales, les bascules A_NOUVEAUX débiteur/créditeur et les comptes soldés à 0', async () => {
    const comptes = [
      { id: 'c1', numeroCompte: '4011', libelle: 'Fournisseurs', classe: 4, statut: 'ACTIF' },
      { id: 'c2', numeroCompte: '4111', libelle: 'Clients', classe: 4, statut: 'ACTIF' },
      { id: 'c3', numeroCompte: '5211', libelle: 'Banque', classe: 5, statut: 'ACTIF' },
    ];
    // c1: A_NOUVEAUX créditeur 100.1255 -> -100.13, mouvement débit 100.1255 -> solde net 0
    // c2: A_NOUVEAUX débiteur 50.3333 -> +50.33, mouvement crédit 150.6667 -> solde final créditeur 100.34
    // c3: A_NOUVEAUX débiteur 49.7922 -> +49.79, mouvement débit 50.5412 -> solde final débiteur 100.33
    const groupByMock = jest.fn().mockImplementation(async ({ where }: any) => {
      const isAn = where.ecriture.journal?.typeJournal === 'A_NOUVEAUX';
      if (isAn) {
        return [
          { compteId: 'c1', _sum: { montantDebit: 0, montantCredit: 100.1255 } },
          { compteId: 'c2', _sum: { montantDebit: 50.3333, montantCredit: 0 } },
          { compteId: 'c3', _sum: { montantDebit: 49.7922, montantCredit: 0 } },
        ];
      }
      return [
        { compteId: 'c1', _sum: { montantDebit: 100.1255, montantCredit: 0 } },
        { compteId: 'c2', _sum: { montantDebit: 0, montantCredit: 150.6667 } },
        { compteId: 'c3', _sum: { montantDebit: 50.5412, montantCredit: 0 } },
      ];
    });

    const prismaMock: any = {
      comptaEcritureLigne: { groupBy: groupByMock },
      comptaCompte: { findMany: jest.fn().mockResolvedValue(comptes) },
    };

    const service = new RestitutionsService(prismaMock);
    const res = await service.getBalanceGenerale(TENANT_A, { exerciceId: EX_2026 });

    const l1 = res.lignes.find((l) => l.compteId === 'c1');
    const l2 = res.lignes.find((l) => l.compteId === 'c2');
    const l3 = res.lignes.find((l) => l.compteId === 'c3');

    // c1 : solde initial créditeur 100.13, mouvement débit 100.13 => soldé à 0 exact (pas de -0)
    expect(l1.soldeInitialCredit).toBe(100.13);
    expect(l1.soldeFinalDebit).toBe(0);
    expect(l1.soldeFinalCredit).toBe(0);

    // c2 : bascule de débiteur initial (50.33) vers créditeur final (100.34)
    expect(l2.soldeInitialDebit).toBe(50.33);
    expect(l2.soldeFinalDebit).toBe(0);
    expect(l2.soldeFinalCredit).toBe(100.34);

    // c3 : débiteur cumulé (49.79 + 50.54 = 100.33)
    expect(l3.soldeInitialDebit).toBe(49.79);
    expect(l3.soldeFinalDebit).toBe(100.33);
    expect(l3.soldeFinalCredit).toBe(0);

    // Contrôle d'équilibre global sur les 6 colonnes
    expect(res.totaux.soldeInitialDebit).toBe(100.12);
    expect(res.totaux.soldeInitialCredit).toBe(100.13);
    expect(res.totaux.mouvementsDebit).toBe(150.67);
    expect(res.totaux.mouvementsCredit).toBe(150.67);
  });
});
