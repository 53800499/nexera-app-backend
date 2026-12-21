import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FecService } from './fec.service';

describe('FecService (Fiscalité — Arrêté 1085-C)', () => {
  let service: FecService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      taxContribuable: {
        findFirst: jest.fn(),
      },
      comptaExercice: {
        findFirst: jest.fn(),
      },
      comptaEcritureLigne: {
        findMany: jest.fn(),
      },
    };
    service = new FecService(prisma);
  });

  it('génère le FEC à partir des écritures comptables validées sans lignes fictives', async () => {
    prisma.taxContribuable.findFirst.mockResolvedValue({
      id: 'contrib-1',
      tenantId: 'tenant-1',
      identifiantFiscalUnique: '3202612345678',
    });
    prisma.comptaExercice.findFirst.mockResolvedValue({
      id: 'ex-2026',
      code: 'EX2026',
      annee: 2026,
      dateDebut: new Date('2026-01-01T00:00:00.000Z'),
      dateFin: new Date('2026-12-31T23:59:59.000Z'),
    });
    prisma.comptaEcritureLigne.findMany.mockResolvedValue([
      {
        ordre: 1,
        montantDebit: 150000,
        montantCredit: 0,
        libelleLigne: 'Solde initial banque',
        compte: { numeroCompte: '521100', libelle: 'Banque locale' },
        compteAuxiliaire: null,
        lettrage: null,
        ecriture: {
          id: 'ec-ran',
          numEcriture: 'AN-2026-00001',
          dateEcriture: new Date('2026-01-01T00:00:00.000Z'),
          refPiece: 'BILAN-2025',
          datePiece: new Date('2026-01-01T00:00:00.000Z'),
          libelle: 'Ouverture exercice 2026',
          journal: {
            codeJournal: 'AN',
            libelle: 'A-Nouveaux',
            typeJournal: 'A_NOUVEAUX',
          },
          validations: [{ decideLe: new Date('2026-01-02T10:00:00.000Z') }],
        },
      },
      {
        ordre: 2,
        montantDebit: 0,
        montantCredit: 150000,
        libelleLigne: 'Report créditeur',
        compte: { numeroCompte: '121000', libelle: 'Report à nouveau créditeur' },
        compteAuxiliaire: null,
        lettrage: null,
        ecriture: {
          id: 'ec-ran',
          numEcriture: 'AN-2026-00001',
          dateEcriture: new Date('2026-01-01T00:00:00.000Z'),
          refPiece: 'BILAN-2025',
          datePiece: new Date('2026-01-01T00:00:00.000Z'),
          libelle: 'Ouverture exercice 2026',
          journal: {
            codeJournal: 'AN',
            libelle: 'A-Nouveaux',
            typeJournal: 'A_NOUVEAUX',
          },
          validations: [{ decideLe: new Date('2026-01-02T10:00:00.000Z') }],
        },
      },
      {
        ordre: 1,
        montantDebit: 590000,
        montantCredit: 0,
        libelleLigne: 'Facture client ACME',
        compte: { numeroCompte: '411100', libelle: 'Clients' },
        compteAuxiliaire: { numeroAuxiliaire: 'CLI-001', libelle: 'ACME SARL' },
        lettrage: { codeLettre: 'AA', lettreLe: new Date('2026-03-15T00:00:00.000Z') },
        ecriture: {
          id: 'ec-vt',
          numEcriture: 'VT-2026-00001',
          dateEcriture: new Date('2026-03-10T00:00:00.000Z'),
          refPiece: 'FA-2026-001',
          datePiece: new Date('2026-03-10T00:00:00.000Z'),
          libelle: 'Vente prestations',
          journal: {
            codeJournal: 'VT',
            libelle: 'Journal des Ventes',
            typeJournal: 'VENTES',
          },
          validations: [{ decideLe: new Date('2026-03-11T09:00:00.000Z') }],
        },
      },
      {
        ordre: 2,
        montantDebit: 0,
        montantCredit: 590000,
        libelleLigne: 'Prestations de services',
        compte: { numeroCompte: '706100', libelle: 'Services vendus' },
        compteAuxiliaire: null,
        lettrage: null,
        ecriture: {
          id: 'ec-vt',
          numEcriture: 'VT-2026-00001',
          dateEcriture: new Date('2026-03-10T00:00:00.000Z'),
          refPiece: 'FA-2026-001',
          datePiece: new Date('2026-03-10T00:00:00.000Z'),
          libelle: 'Vente prestations',
          journal: {
            codeJournal: 'VT',
            libelle: 'Journal des Ventes',
            typeJournal: 'VENTES',
          },
          validations: [{ decideLe: new Date('2026-03-11T09:00:00.000Z') }],
        },
      },
    ]);

    const res = await service.genererFichierFec('tenant-1', 'contrib-1', {
      dateCloture: '2026-12-31',
      separateur: 'POINT_VIRGULE',
      formatFichier: 'CSV',
    } as any);

    expect(res.nomFichier).toBe('FEC_3202612345678_20261231.csv');
    expect(res.lignes).toHaveLength(4);
    expect(res.auditConformite.conforme).toBe(true);
    expect(res.auditConformite.anomalies).toEqual([]);
    expect(res.auditConformite.totalDebit).toBe(740000);
    expect(res.auditConformite.totalCredit).toBe(740000);
    expect(res.auditConformite.ecart).toBe(0);
    // Vérifie la règle Art. 5 alinéa final pour les A-Nouveaux
    expect(res.lignes[0].libEcriture).toBe('REPORT');
    expect(res.lignes[1].libEcriture).toBe('REPORT');
    // Vérifie les champs auxiliaires et lettrage sur l'écriture de vente
    expect(res.lignes[2].numCompteAux).toBe('CLI-001');
    expect(res.lignes[2].letEcriture).toBe('AA');
    expect(res.lignes[2].dateLetEcriture).toBe('20260315');
    expect(res.contenuFichier).not.toContain('25000000');
  });

  it('lève une erreur actionnable si aucune écriture comptable validée existe', async () => {
    prisma.taxContribuable.findFirst.mockResolvedValue({
      id: 'contrib-1',
      tenantId: 'tenant-1',
      identifiantFiscalUnique: '3202612345678',
    });
    prisma.comptaExercice.findFirst.mockResolvedValue({
      id: 'ex-2026',
      code: 'EX2026',
      annee: 2026,
    });
    prisma.comptaEcritureLigne.findMany.mockResolvedValue([]);

    await expect(
      service.genererFichierFec('tenant-1', 'contrib-1', {
        dateCloture: '2026-12-31',
        separateur: 'POINT_VIRGULE',
        formatFichier: 'CSV',
      } as any),
    ).rejects.toThrow(BadRequestException);
  });

  it('lève NotFoundException si le contribuable fiscal est introuvable', async () => {
    prisma.taxContribuable.findFirst.mockResolvedValue(null);

    await expect(
      service.genererFichierFec('tenant-1', 'contrib-inconnu', {
        dateCloture: '2026-12-31',
        separateur: 'POINT_VIRGULE',
        formatFichier: 'CSV',
      } as any),
    ).rejects.toThrow(NotFoundException);
  });
});
