import { DashboardService } from './dashboard.service';

/**
 * Référence historique (ancienne logique JS basée sur findMany)
 * pour garantir l'égalité comptable stricte sur les soldes classe 5 et flux 30j.
 */
function computeLegacyClasse5(
  lignes: Array<{
    tenantId: string;
    statut: string;
    numeroCompte: string;
    libelle: string;
    montantDebit: number;
    montantCredit: number;
  }>,
  tenantId: string,
) {
  let soldeBanques = 0;
  let soldeCaisses = 0;
  const map = new Map<string, { numeroCompte: string; libelle: string; solde: number }>();
  for (const l of lignes) {
    if (l.tenantId !== tenantId || l.statut !== 'VALIDEE' || !l.numeroCompte.startsWith('5')) {
      continue;
    }
    const delta = l.montantDebit - l.montantCredit;
    if (l.numeroCompte.startsWith('52') || l.numeroCompte.startsWith('53')) soldeBanques += delta;
    else if (l.numeroCompte.startsWith('57')) soldeCaisses += delta;
    const cur = map.get(l.numeroCompte) || {
      numeroCompte: l.numeroCompte,
      libelle: l.libelle,
      solde: 0,
    };
    cur.solde += delta;
    map.set(l.numeroCompte, cur);
  }
  return {
    soldeBanques: Math.round(soldeBanques),
    soldeCaisses: Math.round(soldeCaisses),
    soldeActuel: Math.round(soldeBanques + soldeCaisses),
    comptesTresorerie: Array.from(map.values())
      .map((c) => ({ ...c, solde: Math.round(c.solde) }))
      .sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte)),
  };
}

describe('DashboardService.getTresorerieForecast (Étape 2.2 — Non-régression SQL Classe 5)', () => {
  const TENANT_A = 'tenant-a';
  const TENANT_B = 'tenant-b';

  it('retourne des soldes à 0 en 1 seul appel SQL si aucun mouvement classe 5', async () => {
    const queryRawMock = jest.fn().mockResolvedValue([]);
    const prismaMock: any = {
      $queryRaw: queryRawMock,
      payment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }) },
      purchasePayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }) },
      invoice: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      fiscalTvaDeclaration: { findMany: jest.fn().mockResolvedValue([]) },
      expenseReport: { findMany: jest.fn().mockResolvedValue([]) },
      rhCyclePaie: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const service = new DashboardService(prismaMock);
    const res = await service.getTresorerieForecast(TENANT_A);

    expect(res.soldeBanques).toBe(0);
    expect(res.soldeCaisses).toBe(0);
    expect(res.soldeActuel).toBe(0);
    expect(res.encaissements30j).toBe(0);
    expect(res.decaissements30j).toBe(0);
    expect(res.comptesTresorerie).toEqual([]);
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  it('garantit l’égalité stricte (ancienne vs nouvelle) sur 6 000 mouvements classe 5 + décimales + multi-tenant + flux 30j', async () => {
    const comptes = [
      { id: 'c-521', tenantId: TENANT_A, numeroCompte: '5211', libelle: 'Banque BOA' },
      { id: 'c-531', tenantId: TENANT_A, numeroCompte: '5311', libelle: 'Chèques postaux' },
      { id: 'c-571', tenantId: TENANT_A, numeroCompte: '5711', libelle: 'Caisse Principale' },
      { id: 'c-585', tenantId: TENANT_A, numeroCompte: '5850', libelle: 'Virements internes' },
    ];

    const syntheticLines: Array<{
      tenantId: string;
      statut: string;
      compteId: string;
      numeroCompte: string;
      libelle: string;
      montantDebit: number;
      montantCredit: number;
    }> = [];

    for (let i = 0; i < 6000; i++) {
      const cpt = comptes[i % comptes.length];
      const debit = i % 2 === 0 ? Number(((i % 300) + 10.333).toFixed(3)) : 0;
      const credit = i % 2 === 1 ? Number(((i % 180) + 5.125).toFixed(3)) : 0;
      syntheticLines.push({
        tenantId: TENANT_A,
        statut: 'VALIDEE',
        compteId: cpt.id,
        numeroCompte: cpt.numeroCompte,
        libelle: cpt.libelle,
        montantDebit: debit,
        montantCredit: credit,
      });
    }

    // Bruit d'un autre tenant et d'écritures BROUILLON (doivent être ignorés)
    syntheticLines.push(
      {
        tenantId: TENANT_B,
        statut: 'VALIDEE',
        compteId: 'c-521',
        numeroCompte: '5211',
        libelle: 'Banque BOA',
        montantDebit: 9999999,
        montantCredit: 0,
      },
      {
        tenantId: TENANT_A,
        statut: 'BROUILLON',
        compteId: 'c-571',
        numeroCompte: '5711',
        libelle: 'Caisse Principale',
        montantDebit: 7777777,
        montantCredit: 0,
      },
    );

    const queryRawMock = jest.fn().mockImplementation(async (_strings: TemplateStringsArray, ...params: any[]) => {
      const tenantParams = params.filter((p) => typeof p === 'string');
      expect(tenantParams.length).toBeGreaterThanOrEqual(2);
      for (const t of tenantParams) {
        expect(t).toBe(TENANT_A);
      }
      const filtered = syntheticLines.filter(
        (l) => l.tenantId === TENANT_A && l.statut === 'VALIDEE' && l.numeroCompte.startsWith('5'),
      );
      const map = new Map<string, { numeroCompte: string; libelle: string; totalDebit: number; totalCredit: number }>();
      for (const l of filtered) {
        const cur = map.get(l.numeroCompte) || {
          numeroCompte: l.numeroCompte,
          libelle: l.libelle,
          totalDebit: 0,
          totalCredit: 0,
        };
        cur.totalDebit += l.montantDebit;
        cur.totalCredit += l.montantCredit;
        map.set(l.numeroCompte, cur);
      }
      return Array.from(map.values()).sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte));
    });

    const prismaMock: any = {
      $queryRaw: queryRawMock,
      payment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 1250000.4 } }) },
      purchasePayment: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 450000.6 } }) },
      invoice: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      fiscalTvaDeclaration: { findMany: jest.fn().mockResolvedValue([]) },
      expenseReport: { findMany: jest.fn().mockResolvedValue([]) },
      rhCyclePaie: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const service = new DashboardService(prismaMock);
    const legacy = computeLegacyClasse5(syntheticLines, TENANT_A);
    const res = await service.getTresorerieForecast(TENANT_A);

    expect(res.soldeBanques).toBe(legacy.soldeBanques);
    expect(res.soldeCaisses).toBe(legacy.soldeCaisses);
    expect(res.soldeActuel).toBe(legacy.soldeActuel);
    expect(res.comptesTresorerie).toEqual(legacy.comptesTresorerie);
    expect(res.encaissements30j).toBe(1250000);
    expect(res.decaissements30j).toBe(450001);
    expect(res.fluxNet30j).toBe(799999);
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });
});
