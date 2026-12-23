import { ComptaReverseSyncService } from './compta-reverse-sync.service';
import { InvoiceStatus } from '../../invoices/enums/invoice-status.enum';

describe('ComptaReverseSyncService (Relations inverses Comptabilité -> Modules)', () => {
  const TENANT_ID = 'tenant-1';
  const USER_ID = 'user-validator';

  const makeAuditMock = () => ({
    tracer: jest.fn().mockResolvedValue(undefined),
  });

  it('bloque toute boucle infinie sur les écritures issues de MOTEUR_REGLES ou avec evenementSourceId ou préfixe auto', async () => {
    const prismaMock: any = {};
    const service = new ComptaReverseSyncService(prismaMock, makeAuditMock() as any);

    const resAuto = await service.syncValidatedEcriture(
      TENANT_ID,
      { id: 'e1', statut: 'VALIDEE', origine: 'MOTEUR_REGLES', lignes: [{}, {}] },
      USER_ID,
    );
    expect(resAuto.skipped).toBe(true);
    expect(resAuto.reason).toBe('ORIGIN_MOTEUR_REGLES');

    const resEvt = await service.syncValidatedEcriture(
      TENANT_ID,
      { id: 'e2', statut: 'VALIDEE', origine: 'MANUELLE', evenementSourceId: 'evt-1', lignes: [{}, {}] },
      USER_ID,
    );
    expect(resEvt.skipped).toBe(true);
    expect(resEvt.reason).toBe('HAS_EVENT_SOURCE');

    const resCaisse = await service.syncValidatedEcriture(
      TENANT_ID,
      { id: 'e3', statut: 'VALIDEE', origine: 'MANUELLE', refPiece: 'CAISSE-01', lignes: [{}, {}] },
      USER_ID,
    );
    expect(resCaisse.skipped).toBe(true);
  });

  it('synchronise une écriture manuelle 521/411 vers Encaissements (Payment + Imputation + Facture PAID)', async () => {
    const paymentCreate = jest.fn().mockResolvedValue({ id: 'pay-1' });
    const imputationCreate = jest.fn().mockResolvedValue({ id: 'imp-1' });
    const invoiceUpdate = jest.fn().mockResolvedValue({ id: 'inv-1', status: InvoiceStatus.PAID });

    const prismaMock: any = {
      payment: { findFirst: jest.fn().mockResolvedValue(null) },
      client: { findFirst: jest.fn().mockResolvedValue({ id: 'cli-1' }) },
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'inv-1',
            number: 'FAC-2026-001',
            clientId: 'cli-1',
            totalTtc: 500000,
            amountPaid: 0,
            amountDue: 500000,
          },
        ]),
      },
      $transaction: jest.fn().mockImplementation(async (cb: any) =>
        cb({
          payment: { create: paymentCreate },
          paymentImputation: { create: imputationCreate },
          invoice: { update: invoiceUpdate },
        }),
      ),
    };

    const service = new ComptaReverseSyncService(prismaMock, makeAuditMock() as any);
    const res = await service.syncValidatedEcriture(
      TENANT_ID,
      {
        id: 'ec-1',
        statut: 'VALIDEE',
        origine: 'MANUELLE',
        numEcriture: 'BQ-2026-00001',
        dateEcriture: new Date('2026-05-10'),
        refPiece: 'FAC-2026-001',
        libelle: 'Virement client FAC-2026-001',
        saisiPar: 'user-saisie',
        creePar: 'user-saisie',
        lignes: [
          { compte: { numeroCompte: '521100' }, montantDebit: 500000, montantCredit: 0 },
          {
            compte: { numeroCompte: '411100' },
            compteAuxiliaire: { tiersReferenceExterne: 'cli-1', libelle: 'Client Alpha' },
            montantDebit: 0,
            montantCredit: 500000,
          },
        ],
      },
      USER_ID,
    );

    expect(res.skipped).toBe(false);
    expect(res.syncedModules).toEqual([
      {
        module: 'ENCAISSEMENTS',
        action: 'PAYMENT_CREATED',
        entityId: 'pay-1',
        amount: 500000,
      },
    ]);
    expect(paymentCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          clientId: 'cli-1',
          reference: 'COMPTA-BQ-2026-00001',
          amount: 500000,
        }),
      }),
    );
    expect(invoiceUpdate).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      data: { amountPaid: 500000, amountDue: 0, status: InvoiceStatus.PAID },
    });
  });

  it('synchronise une écriture manuelle 2442/404 vers Immobilisations (FixedAsset) et 571 vers Caisse ouverte', async () => {
    const assetCreate = jest.fn().mockResolvedValue({ id: 'asset-1' });
    const cashMoveCreate = jest.fn().mockResolvedValue({ id: 'cm-1' });
    const cashSessionUpdate = jest.fn().mockResolvedValue({ id: 'sess-1' });

    const prismaMock: any = {
      fixedAsset: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: assetCreate,
      },
      cashRegisterMovement: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: cashMoveCreate,
      },
      cashRegisterSession: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'sess-1',
          soldeOuverture: 100000,
          totalEntrees: 0,
          totalSorties: 0,
        }),
        update: cashSessionUpdate,
      },
    };

    const service = new ComptaReverseSyncService(prismaMock, makeAuditMock() as any);
    const res = await service.syncValidatedEcriture(
      TENANT_ID,
      {
        id: 'ec-2',
        statut: 'VALIDEE',
        origine: 'MANUELLE',
        numEcriture: 'CA-2026-00002',
        dateEcriture: new Date('2026-05-12'),
        libelle: 'Achat ordinateur portable comptant',
        saisiPar: 'user-saisie',
        creePar: 'user-saisie',
        lignes: [
          {
            compte: { numeroCompte: '244200' },
            libelleLigne: 'PC Portable Dell',
            montantDebit: 650000,
            montantCredit: 0,
          },
          {
            compte: { numeroCompte: '571100' },
            libelleLigne: 'Règlement espèces',
            montantDebit: 0,
            montantCredit: 650000,
          },
        ],
      },
      USER_ID,
    );

    expect(res.skipped).toBe(false);
    expect(res.syncedModules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ module: 'IMMOBILISATIONS', action: 'FIXED_ASSET_CREATED', amount: 650000 }),
        expect.objectContaining({ module: 'TRESORERIE_CAISSE', action: 'CASH_MOVEMENT_SYNCED', amount: -650000 }),
      ]),
    );
    expect(assetCreate).toHaveBeenCalledTimes(1);
    expect(cashMoveCreate).toHaveBeenCalledTimes(1);
  });
});
