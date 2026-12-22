import { CabinetExpertEngineService } from './cabinet-expert-engine.service';

describe('CabinetExpertEngineService (Étape 2.3 — Non-régression SQL Audit OHADA & Plaquette SIG)', () => {
  const CAB_ID = 'cabinet-1';
  const COMP_ID = 'company-1';
  const EX_ID = 'ex-2026';

  function buildBasePrisma(sqlBalanceRows: any[], overrides: Record<string, any> = {}) {
    return {
      cabinetCompanyAccess: {
        findFirst: jest.fn().mockResolvedValue({ id: 'link-1', isActive: true }),
      },
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ id: COMP_ID, name: 'Société Alpha SARL' }),
      },
      comptaExercice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: EX_ID,
            code: 'EX-2026',
            statut: 'OUVERT',
            dateDebut: new Date('2026-01-01'),
            dateFin: new Date('2026-12-31'),
            periodes: [],
          },
        ]),
      },
      $queryRaw: jest.fn().mockResolvedValue(sqlBalanceRows),
      comptaEcritureLigne: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      comptaEcriture: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(120),
      },
      fiscalTvaDeclaration: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      rhBulletinPaie: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      fixedAsset: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      cabinetPassageFiscal: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      ...overrides,
    };
  }

  it('détecte exactement AUD-01 (caisse créditrice), AUD-02 (compte 471) et AUD-03 (401 débiteur) via balance SQL 1-RTT', async () => {
    const prismaMock = buildBasePrisma([
      { numeroCompte: '5711', intitule: 'Caisse Principale', debit: 100000, credit: 150000 }, // -50 000 -> AUD-01 CRITIQUE
      { numeroCompte: '4711', intitule: 'Compte d’attente', debit: 25000, credit: 0 }, // +25 000 -> AUD-02 CRITIQUE
      { numeroCompte: '4011', intitule: 'Fournisseurs', debit: 80000, credit: 30000 }, // +50 000 débiteur -> AUD-03 ALERTE
      { numeroCompte: '7011', intitule: 'Ventes marchandises', debit: 0, credit: 5000000 },
    ]);

    const service = new CabinetExpertEngineService(prismaMock as any);
    const res = await service.runAuditControls(CAB_ID, COMP_ID, 2026);

    const aud01 = res.controls.find((c) => c.code === 'AUD-01');
    const aud02 = res.controls.find((c) => c.code === 'AUD-02');
    const aud03 = res.controls.find((c) => c.code === 'AUD-03');

    expect(aud01?.severite).toBe('CRITIQUE');
    expect(aud01?.montantImpact).toBe(50000);
    expect(aud02?.severite).toBe('CRITIQUE');
    expect(aud02?.montantImpact).toBe(25000);
    expect(aud03?.severite).toBe('ALERTE');
    expect(aud03?.montantImpact).toBe(50000);
    expect(res.synthese.pretPourCloture).toBe(false);
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('calcule exactement la Plaquette SIG, CAF, FR/BFR/TN et déclenche l’alerte OHADA Art. 664 AUSCGIE', async () => {
    // Capital social = 10 000 000, Résultat net = -7 000 000 => Capitaux propres = 3 000 000 < 5 000 000 (Art. 664!)
    const prismaMock = buildBasePrisma([
      { numeroCompte: '1011', intitule: 'Capital social', debit: 0, credit: 10000000 },
      { numeroCompte: '2442', intitule: 'Matériel informatique', debit: 4000000, credit: 0 },
      { numeroCompte: '3110', intitule: 'Stocks marchandises', debit: 1500000, credit: 0 },
      { numeroCompte: '4111', intitule: 'Clients', debit: 2000000, credit: 0 },
      { numeroCompte: '4011', intitule: 'Fournisseurs', debit: 0, credit: 1000000 },
      { numeroCompte: '7011', intitule: 'Ventes marchandises', debit: 0, credit: 8000000 },
      { numeroCompte: '6011', intitule: 'Achats marchandises', debit: 5000000, credit: 0 },
      { numeroCompte: '6220', intitule: 'Loyers', debit: 4000000, credit: 0 },
      { numeroCompte: '6611', intitule: 'Salaires', debit: 5000000, credit: 0 },
      { numeroCompte: '6813', intitule: 'Dotations amort.', debit: 1000000, credit: 0 },
    ]);

    const service = new CabinetExpertEngineService(prismaMock as any);
    const res = await service.getPlaquetteGestion(CAB_ID, COMP_ID, 2026);

    expect(res.sig.chiffreAffaires).toBe(8000000);
    expect(res.sig.margeCommerciale).toBe(3000000);
    expect(res.sig.valeurAjoutee).toBe(-1000000);
    expect(res.sig.ebe).toBe(-6000000);
    expect(res.sig.resultatExploitation).toBe(-7000000);
    expect(res.sig.resultatNet).toBe(-7000000);
    expect(res.sig.caf).toBe(-6000000);
    expect(res.equilibreFinancier.capitauxPropres).toBe(3000000);
    expect(res.equilibreFinancier.bfr).toBe(2500000);
    expect(res.alerteLegale.art664OhadaDeclenchee).toBe(true);
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('calcule exactement getPassageFiscal (réintégration 647 auto + IS / IMF)', async () => {
    const prismaMock = buildBasePrisma([
      { numeroCompte: '7011', intitule: 'Ventes', debit: 0, credit: 50000000 },
      { numeroCompte: '6011', intitule: 'Achats', debit: 30000000, credit: 0 },
      { numeroCompte: '6471', intitule: 'Pénalités fiscales', debit: 500000, credit: 0 },
    ]);

    const service = new CabinetExpertEngineService(prismaMock as any);
    const res: any = await service.getPassageFiscal(CAB_ID, COMP_ID, 2026);

    expect(res.resultatComptable).toBe(19500000);
    expect(res.chiffreAffaires).toBe(50000000);
    expect(res.reintegrationsJson).toHaveLength(1);
    expect(res.reintegrationsJson[0].montant).toBe(500000);
    expect(res.resultatFiscal).toBe(20000000);
    expect(res.isCalcule).toBe(6000000);
    expect(res.impotMinimumForfaitaire).toBe(500000);
    expect(res.isDu).toBe(6000000);
  });
});
