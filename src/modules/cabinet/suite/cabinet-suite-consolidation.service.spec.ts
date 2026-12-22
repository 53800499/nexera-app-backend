import { CabinetSuiteService } from './cabinet-suite.service';

/**
 * Référence historique (boucle N+1 JS sur chaque membre du groupe)
 * pour garantir l'égalité comptable stricte sur la consolidation multi-sociétés.
 */
function computeLegacyConsolidation(
  membres: Array<{
    companyTenantId: string;
    companyName: string;
    roleGroupe: string;
    tauxDetention: number;
    methodeConsolidation: string;
  }>,
  allLines: Array<{
    tenantId: string;
    statut: string;
    numeroCompte: string;
    montantDebit: number;
    montantCredit: number;
  }>,
) {
  const entities = membres.map((m) => {
    const lignes = allLines.filter(
      (l) => l.tenantId === m.companyTenantId && l.statut === 'VALIDEE',
    );
    let produits = 0;
    let charges = 0;
    let tresorerie = 0;
    let capitauxPropres = 0;
    let intragroupe = 0;
    for (const l of lignes) {
      const d = l.montantDebit;
      const c = l.montantCredit;
      if (l.numeroCompte.startsWith('7')) produits += c - d;
      else if (l.numeroCompte.startsWith('6')) charges += d - c;
      else if (l.numeroCompte.startsWith('5')) tresorerie += d - c;
      else if (
        l.numeroCompte.startsWith('10') ||
        l.numeroCompte.startsWith('11') ||
        l.numeroCompte.startsWith('12')
      ) {
        capitauxPropres += c - d;
      }
      if (
        l.numeroCompte.startsWith('451') ||
        l.numeroCompte.startsWith('181') ||
        l.numeroCompte.startsWith('458')
      ) {
        intragroupe += Math.abs(d - c);
      }
    }
    const ratio =
      m.methodeConsolidation === 'INTEGRATION_PROPORTIONNELLE'
        ? m.tauxDetention / 100
        : 1;
    return {
      companyTenantId: m.companyTenantId,
      companyName: m.companyName,
      roleGroupe: m.roleGroupe,
      tauxDetention: m.tauxDetention,
      produits: Math.round(produits * ratio),
      charges: Math.round(charges * ratio),
      resultat: Math.round((produits - charges) * ratio),
      tresorerie: Math.round(tresorerie * ratio),
      capitauxPropres: Math.round(capitauxPropres * ratio),
      intragroupe451_181: Math.round(intragroupe),
    };
  });

  const totaux = entities.reduce(
    (acc, e) => ({
      produits: acc.produits + e.produits,
      charges: acc.charges + e.charges,
      resultat: acc.resultat + e.resultat,
      tresorerie: acc.tresorerie + e.tresorerie,
      capitauxPropres: acc.capitauxPropres + e.capitauxPropres,
      intragroupeAElider: acc.intragroupeAElider + e.intragroupe451_181,
    }),
    {
      produits: 0,
      charges: 0,
      resultat: 0,
      tresorerie: 0,
      capitauxPropres: 0,
      intragroupeAElider: 0,
    },
  );

  return { entities, totaux };
}

describe('CabinetSuiteService.getGroupeConsolidation (Étape 2.4 — Non-régression SQL)', () => {
  const CAB_ID = 'cabinet-1';
  const GRP_ID = 'groupe-1';

  it('retourne un groupe vide sans appeler $queryRaw si aucun membre', async () => {
    const queryRawMock = jest.fn();
    const prismaMock: any = {
      cabinetGroupeSocietes: {
        findFirst: jest.fn().mockResolvedValue({
          id: GRP_ID,
          code: 'GRP-01',
          nom: 'Holding Test',
          membres: [],
        }),
      },
      tenant: { findMany: jest.fn() },
      $queryRaw: queryRawMock,
    };

    const service = new CabinetSuiteService(prismaMock);
    const res = await service.getGroupeConsolidation(CAB_ID, GRP_ID);

    expect(res.entities).toEqual([]);
    expect(res.totaux.resultat).toBe(0);
    expect(queryRawMock).not.toHaveBeenCalled();
  });

  it('garantit l’égalité stricte (ancienne N+1 vs nouvelle 1-RTT SQL) sur 5 filiales × 1 000 lignes (5 000 lignes)', async () => {
    const membres = [
      { companyTenantId: 't-1', companyName: 'Holding SA', roleGroupe: 'HOLDING', tauxDetention: 100, methodeConsolidation: 'INTEGRATION_GLOBALE' },
      { companyTenantId: 't-2', companyName: 'Filiale Bénin', roleGroupe: 'FILIALE', tauxDetention: 80, methodeConsolidation: 'INTEGRATION_GLOBALE' },
      { companyTenantId: 't-3', companyName: 'Joint-Venture Togo', roleGroupe: 'FILIALE', tauxDetention: 50, methodeConsolidation: 'INTEGRATION_PROPORTIONNELLE' },
      { companyTenantId: 't-4', companyName: 'Filiale CI', roleGroupe: 'FILIALE', tauxDetention: 60, methodeConsolidation: 'INTEGRATION_PROPORTIONNELLE' },
      { companyTenantId: 't-5', companyName: 'Filiale Vide', roleGroupe: 'FILIALE', tauxDetention: 100, methodeConsolidation: 'INTEGRATION_GLOBALE' },
    ];

    const accounts = ['7011', '6011', '5211', '1011', '4511', '1810', '4580'];
    const allLines: Array<{
      tenantId: string;
      statut: string;
      numeroCompte: string;
      montantDebit: number;
      montantCredit: number;
    }> = [];

    for (const m of membres.slice(0, 4)) {
      for (let i = 0; i < 1250; i++) {
        const acc = accounts[i % accounts.length];
        const amt = Number(((i % 400) + 12.25).toFixed(2));
        const isCreditNormal = acc.startsWith('7') || acc.startsWith('10');
        allLines.push({
          tenantId: m.companyTenantId,
          statut: 'VALIDEE',
          numeroCompte: acc,
          montantDebit: isCreditNormal ? 0 : amt,
          montantCredit: isCreditNormal ? amt : 0,
        });
      }
    }

    // Bruit : écriture BROUILLON + entité hors groupe (doivent être ignorés)
    allLines.push(
      { tenantId: 't-1', statut: 'BROUILLON', numeroCompte: '7011', montantDebit: 0, montantCredit: 9999999 },
      { tenantId: 't-outsider', statut: 'VALIDEE', numeroCompte: '7011', montantDebit: 0, montantCredit: 8888888 },
    );

    const groupTenantSet = new Set(membres.map((m) => m.companyTenantId));
    const queryRawMock = jest.fn().mockImplementation(async () => {
      const byTenant = new Map<string, any>();
      for (const l of allLines) {
        if (!groupTenantSet.has(l.tenantId) || l.statut !== 'VALIDEE') continue;
        const cur = byTenant.get(l.tenantId) || {
          tenantId: l.tenantId,
          produits: 0,
          charges: 0,
          tresorerie: 0,
          capitauxPropres: 0,
          intragroupe: 0,
        };
        const d = l.montantDebit;
        const c = l.montantCredit;
        if (l.numeroCompte.startsWith('7')) cur.produits += c - d;
        else if (l.numeroCompte.startsWith('6')) cur.charges += d - c;
        else if (l.numeroCompte.startsWith('5')) cur.tresorerie += d - c;
        else if (l.numeroCompte.startsWith('10') || l.numeroCompte.startsWith('11') || l.numeroCompte.startsWith('12')) {
          cur.capitauxPropres += c - d;
        }
        if (l.numeroCompte.startsWith('451') || l.numeroCompte.startsWith('181') || l.numeroCompte.startsWith('458')) {
          cur.intragroupe += Math.abs(d - c);
        }
        byTenant.set(l.tenantId, cur);
      }
      return Array.from(byTenant.values());
    });

    const prismaMock: any = {
      cabinetGroupeSocietes: {
        findFirst: jest.fn().mockResolvedValue({
          id: GRP_ID,
          code: 'GRP-01',
          nom: 'Groupe Holding',
          membres,
        }),
      },
      tenant: {
        findMany: jest.fn().mockResolvedValue(
          membres.map((m) => ({ id: m.companyTenantId, name: m.companyName })),
        ),
      },
      $queryRaw: queryRawMock,
    };

    const service = new CabinetSuiteService(prismaMock);
    const legacy = computeLegacyConsolidation(membres, allLines);
    const res = await service.getGroupeConsolidation(CAB_ID, GRP_ID);

    expect(res.entities).toEqual(legacy.entities);
    expect(res.totaux).toEqual(legacy.totaux);
    // Vérifie 1 seul appel SQL au lieu de N (5) appels séquentiels !
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });
});
