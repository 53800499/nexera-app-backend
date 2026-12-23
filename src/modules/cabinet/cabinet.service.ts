import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { TenantType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { ComptaReverseSyncService } from '../comptabilite/moteur-regles/compta-reverse-sync.service';
import { CabinetMessages } from './constants/cabinet-messages';
import {
  generateCabinetInviteCode,
  normalizeCabinetInviteCode,
} from './utils/cabinet-invite.util';
import type { CabinetAccessDto } from './dto/cabinet-access.dto';
import {
  CABINET_SCOPE_PERMISSIONS,
  type CabinetScopePermissionCode,
  normalizeCabinetLinkPermissions,
} from './constants/cabinet-scope.constants';

@Injectable()
export class CabinetService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly jwtService?: JwtService,
    @Optional() private readonly reverseSyncService?: ComptaReverseSyncService,
  ) {}

  private async assertCabinetTenant(cabinetTenantId: string) {
    const cabinet = await this.prisma.tenant.findUnique({
      where: { id: cabinetTenantId },
    });
    if (!cabinet || cabinet.type !== TenantType.cabinet) {
      throw new BadRequestException(CabinetMessages.INVALID_CABINET);
    }
    return cabinet;
  }

  private async createUniqueInviteCode(): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const inviteCode = generateCabinetInviteCode();
      const existing = await this.prisma.tenant.findUnique({
        where: { cabinetInviteCode: inviteCode },
      });
      if (!existing) {
        return inviteCode;
      }
    }
    throw new BadRequestException(
      "Impossible de générer un code d'invitation unique.",
    );
  }

  async getInviteCode(cabinetTenantId: string) {
    const cabinet = await this.assertCabinetTenant(cabinetTenantId);
    if (cabinet.cabinetInviteCode) {
      return { inviteCode: cabinet.cabinetInviteCode };
    }

    const inviteCode = await this.createUniqueInviteCode();
    await this.prisma.tenant.update({
      where: { id: cabinetTenantId },
      data: { cabinetInviteCode: inviteCode },
    });

    return { inviteCode };
  }

  async regenerateInviteCode(cabinetTenantId: string) {
    await this.assertCabinetTenant(cabinetTenantId);
    const inviteCode = await this.createUniqueInviteCode();
    await this.prisma.tenant.update({
      where: { id: cabinetTenantId },
      data: { cabinetInviteCode: inviteCode },
    });
    return { inviteCode };
  }

  private async resolveCabinetTenantIdFromInviteCode(rawCode: string) {
    const inviteCode = normalizeCabinetInviteCode(rawCode);
    const cabinet = await this.prisma.tenant.findFirst({
      where: { cabinetInviteCode: inviteCode, type: TenantType.cabinet },
    });
    if (!cabinet) {
      throw new BadRequestException(CabinetMessages.INVALID_INVITE_CODE);
    }
    return cabinet.id;
  }

  async lookupAccessByInviteCode(companyTenantId: string, rawCode: string) {
    const cleaned = (rawCode || '').trim();
    if (cleaned.length < 6) {
      return { found: false, alreadyAuthorized: false, permissions: [] as string[] };
    }
    const inviteCode = normalizeCabinetInviteCode(cleaned);
    const cabinet = await this.prisma.tenant.findFirst({
      where: { cabinetInviteCode: inviteCode, type: TenantType.cabinet },
      select: { id: true, name: true },
    });
    if (!cabinet) {
      return { found: false, alreadyAuthorized: false, permissions: [] as string[] };
    }

    const link = await this.prisma.cabinetCompanyAccess.findUnique({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId: cabinet.id,
          companyTenantId,
        },
      },
    });

    return {
      found: true,
      cabinetName: cabinet.name,
      alreadyAuthorized: Boolean(link),
      permissions: link ? normalizeCabinetLinkPermissions(link.permissions) : [],
    };
  }

  async grantAccessFromDto(
    dto: CabinetAccessDto,
    companyTenantId: string,
    actorTenantId: string,
  ) {
    let cabinetTenantId = dto.cabinetTenantId;

    if (dto.inviteCode) {
      cabinetTenantId = await this.resolveCabinetTenantIdFromInviteCode(
        dto.inviteCode,
      );
    }

    if (!cabinetTenantId) {
      throw new BadRequestException(CabinetMessages.INVITE_IDENTIFIER_REQUIRED);
    }

    return this.grantAccess(
      cabinetTenantId,
      companyTenantId,
      actorTenantId,
      dto.permissions,
    );
  }

  async listLinkedCompanies(cabinetTenantId: string) {
    const links = await this.prisma.cabinetCompanyAccess.findMany({
      where: { cabinetTenantId },
      include: {
        companyTenant: { select: { id: true, name: true, type: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return links.map((link) => ({
      id: link.companyTenant.id,
      name: link.companyTenant.name,
      type: link.companyTenant.type,
      linkedAt: link.createdAt,
      permissions: normalizeCabinetLinkPermissions(link.permissions),
    }));
  }

  async listAuthorizedCabinets(companyTenantId: string) {
    const company = await this.prisma.tenant.findUnique({
      where: { id: companyTenantId },
    });
    if (!company || company.type !== TenantType.company) {
      throw new BadRequestException(CabinetMessages.COMPANY_ONLY_LIST);
    }

    const links = await this.prisma.cabinetCompanyAccess.findMany({
      where: { companyTenantId },
      include: {
        cabinetTenant: { select: { id: true, name: true, type: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const cabinetTenantIds = links.map((link) => link.cabinetTenantId);
    const [cabinetEntites, cabinetSettings] = await Promise.all([
      this.prisma.cabinetEntite.findMany({
        where: { tenantId: { in: cabinetTenantIds }, isDeleted: false },
      }),
      this.prisma.tenantSettings.findMany({
        where: { tenantId: { in: cabinetTenantIds } },
      }),
    ]);

    const entiteByTenant = new Map(cabinetEntites.map((e) => [e.tenantId, e]));
    const settingsByTenant = new Map(cabinetSettings.map((s) => [s.tenantId, s]));

    return links.map((link) => {
      const entite = entiteByTenant.get(link.cabinetTenantId);
      const settings = settingsByTenant.get(link.cabinetTenantId);

      const addressString =
        entite?.adresse ||
        (settings?.companyAddress && typeof settings.companyAddress === 'object'
          ? [
              (settings.companyAddress as any).street,
              (settings.companyAddress as any).postalCode,
              (settings.companyAddress as any).city,
              (settings.companyAddress as any).country,
            ]
              .filter(Boolean)
              .join(', ')
          : (settings?.companyAddress as string) || null);

      return {
        id: link.cabinetTenant.id,
        name: entite?.raisonSociale || settings?.legalName || link.cabinetTenant.name,
        type: link.cabinetTenant.type,
        linkedAt: link.createdAt,
        permissions: normalizeCabinetLinkPermissions(link.permissions),
        details: {
          raisonSociale: entite?.raisonSociale || settings?.legalName || link.cabinetTenant.name,
          email: entite?.emailContact || settings?.companyEmail || null,
          telephone: entite?.telephone || settings?.companyPhone || null,
          adresse: addressString || null,
          numeroInscriptionOrdre: entite?.numeroInscriptionOrdre || null,
          paysCode: entite?.paysCode || 'BJ',
          siret: settings?.siret || null,
        },
      };
    });
  }

  async grantAccess(
    cabinetTenantId: string,
    companyTenantId: string,
    actorTenantId: string,
    permissionsInput?: string[] | null,
  ) {
    if (actorTenantId !== companyTenantId) {
      throw new ForbiddenException(CabinetMessages.ONLY_COMPANY_CAN_GRANT);
    }

    const [cabinet, company] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: cabinetTenantId } }),
      this.prisma.tenant.findUnique({ where: { id: companyTenantId } }),
    ]);

    if (!cabinet || cabinet.type !== TenantType.cabinet) {
      throw new BadRequestException(CabinetMessages.INVALID_CABINET);
    }
    if (!company || company.type !== TenantType.company) {
      throw new BadRequestException(CabinetMessages.INVALID_COMPANY);
    }

    const permissions = normalizeCabinetLinkPermissions(permissionsInput);

    const link = await this.prisma.cabinetCompanyAccess.upsert({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId,
          companyTenantId,
        },
      },
      create: { cabinetTenantId, companyTenantId, permissions },
      update: { permissions },
    });

    return {
      message: CabinetMessages.ACCESS_GRANTED,
      link,
    };
  }

  async revokeAccess(
    cabinetTenantId: string,
    companyTenantId: string,
    actorTenantId: string,
  ) {
    if (actorTenantId !== companyTenantId) {
      throw new ForbiddenException(CabinetMessages.ONLY_COMPANY_CAN_REVOKE);
    }

    const [cabinet, company] = await Promise.all([
      this.prisma.tenant.findUnique({ where: { id: cabinetTenantId } }),
      this.prisma.tenant.findUnique({ where: { id: companyTenantId } }),
    ]);

    if (!cabinet || cabinet.type !== TenantType.cabinet) {
      throw new BadRequestException(CabinetMessages.INVALID_CABINET);
    }
    if (!company || company.type !== TenantType.company) {
      throw new BadRequestException(CabinetMessages.INVALID_COMPANY);
    }

    const existing = await this.prisma.cabinetCompanyAccess.findUnique({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId,
          companyTenantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(CabinetMessages.ACCESS_NOT_FOUND);
    }

    await this.prisma.cabinetCompanyAccess.delete({
      where: { id: existing.id },
    });

    return {
      message: CabinetMessages.ACCESS_REVOKED,
      cabinetTenantId,
      companyTenantId,
    };
  }

  async updateCabinetPermissions(
    cabinetTenantId: string,
    companyTenantId: string,
    actorTenantId: string,
    permissionsInput: string[],
  ) {
    if (actorTenantId !== companyTenantId) {
      throw new ForbiddenException(CabinetMessages.ONLY_COMPANY_CAN_GRANT);
    }

    const permissions = normalizeCabinetLinkPermissions(permissionsInput);

    const existing = await this.prisma.cabinetCompanyAccess.findUnique({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId,
          companyTenantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(CabinetMessages.ACCESS_NOT_FOUND);
    }

    const link = await this.prisma.cabinetCompanyAccess.update({
      where: { id: existing.id },
      data: { permissions },
    });

    return {
      message: CabinetMessages.PERMISSIONS_UPDATED,
      link,
      permissions: normalizeCabinetLinkPermissions(link.permissions),
    };
  }

  async listCompanyInvoices(
    cabinetTenantId: string,
    companyTenantId: string,
    page = 1,
    limit = 50,
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.INVOICES_READ,
    );

    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where: { tenantId: companyTenantId },
        orderBy: { issueDate: 'desc' },
        skip,
        take: limit,
        include: { client: { select: { companyName: true } } },
      }),
      this.prisma.invoice.count({ where: { tenantId: companyTenantId } }),
    ]);

    return { items, total, page, limit };
  }

  async listCompanyPayments(
    cabinetTenantId: string,
    companyTenantId: string,
    page = 1,
    limit = 50,
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.PAYMENTS_READ,
    );

    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        where: { tenantId: companyTenantId },
        orderBy: { paymentDate: 'desc' },
        skip,
        take: limit,
        include: {
          client: { select: { id: true, companyName: true } },
          imputations: {
            include: {
              invoice: { select: { id: true, number: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      this.prisma.payment.count({ where: { tenantId: companyTenantId } }),
    ]);

    return { items, total, page, limit };
  }

  async listCompanyClients(
    cabinetTenantId: string,
    companyTenantId: string,
    page = 1,
    limit = 50,
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.CLIENTS_READ,
    );

    const skip = (page - 1) * limit;
    const [items, total] = await Promise.all([
      this.prisma.client.findMany({
        where: { tenantId: companyTenantId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: {
          contacts: {
            where: { isPrimary: true },
            take: 1,
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              phone: true,
              isPrimary: true,
            },
          },
          _count: {
            select: {
              invoices: true,
              payments: true,
            },
          },
        },
      }),
      this.prisma.client.count({
        where: { tenantId: companyTenantId, deletedAt: null },
      }),
    ]);

    return { items, total, page, limit };
  }

  async getCompanyAccounting(
    cabinetTenantId: string,
    companyTenantId: string,
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.ACCOUNTING_READ,
    );

    const exercices = await (this.prisma as any).comptaExercice.findMany({
      where: { tenantId: companyTenantId },
      orderBy: { dateDebut: 'desc' },
      take: 5,
    });
    const exerciceActif =
      exercices.find((e: any) => e.statut === 'OUVERT') || exercices[0] || null;

    if (!exerciceActif) {
      return {
        exercices: [],
        exerciceActif: null,
        kpis: {
          totalDebit: 0,
          totalCredit: 0,
          ecrituresValidees: 0,
          ecrituresEnAttente: 0,
          resultatNetEstime: 0,
        },
        balance: [],
        ecritures: [],
      };
    }

    const [lignes, ecritures, ecrituresValidees, ecrituresEnAttente] =
      await Promise.all([
        (this.prisma as any).comptaEcritureLigne.findMany({
          where: {
            ecriture: {
              tenantId: companyTenantId,
              exerciceId: exerciceActif.id,
              statut: 'VALIDEE',
            },
          },
          include: {
            compte: { select: { id: true, numeroCompte: true, libelle: true, classe: true } },
          },
        }),
        (this.prisma as any).comptaEcriture.findMany({
          where: {
            tenantId: companyTenantId,
            exerciceId: exerciceActif.id,
          },
          include: {
            journal: { select: { codeJournal: true, libelle: true } },
            lignes: {
              include: {
                compte: { select: { numeroCompte: true, libelle: true } },
              },
              orderBy: { ordre: 'asc' },
            },
          },
          orderBy: [{ dateEcriture: 'desc' }, { creeLe: 'desc' }],
          take: 50,
        }),
        (this.prisma as any).comptaEcriture.count({
          where: {
            tenantId: companyTenantId,
            exerciceId: exerciceActif.id,
            statut: 'VALIDEE',
          },
        }),
        (this.prisma as any).comptaEcriture.count({
          where: {
            tenantId: companyTenantId,
            exerciceId: exerciceActif.id,
            statut: { in: ['BROUILLON', 'EN_ATTENTE_VALIDATION'] },
          },
        }),
      ]);

    const balanceMap = new Map<
      string,
      {
        numeroCompte: string;
        libelle: string;
        classe: number;
        totalDebit: number;
        totalCredit: number;
        soldeDebiteur: number;
        soldeCrediteur: number;
      }
    >();

    let totalDebit = 0;
    let totalCredit = 0;
    let totalProduits = 0;
    let totalCharges = 0;

    for (const l of lignes || []) {
      const num = l.compte?.numeroCompte || '';
      if (!num) continue;
      const d = Number(l.montantDebit || 0);
      const c = Number(l.montantCredit || 0);
      totalDebit += d;
      totalCredit += c;
      if (num.startsWith('7')) totalProduits += c - d;
      if (num.startsWith('6')) totalCharges += d - c;

      const cur = balanceMap.get(num) || {
        numeroCompte: num,
        libelle: l.compte?.libelle || num,
        classe: Number(l.compte?.classe || num[0] || 0),
        totalDebit: 0,
        totalCredit: 0,
        soldeDebiteur: 0,
        soldeCrediteur: 0,
      };
      cur.totalDebit += d;
      cur.totalCredit += c;
      cur.soldeDebiteur = Math.max(0, cur.totalDebit - cur.totalCredit);
      cur.soldeCrediteur = Math.max(0, cur.totalCredit - cur.totalDebit);
      balanceMap.set(num, cur);
    }

    const balance = Array.from(balanceMap.values()).sort((a, b) =>
      a.numeroCompte.localeCompare(b.numeroCompte),
    );

    return {
      exercices,
      exerciceActif,
      kpis: {
        totalDebit: Math.round(totalDebit * 100) / 100,
        totalCredit: Math.round(totalCredit * 100) / 100,
        ecrituresValidees,
        ecrituresEnAttente,
        resultatNetEstime: Math.round((totalProduits - totalCharges) * 100) / 100,
      },
      balance,
      ecritures: ecritures.map((e: any) => ({
        id: e.id,
        numEcriture: e.numEcriture,
        dateEcriture: e.dateEcriture,
        libelle: e.libelle,
        refPiece: e.refPiece,
        statut: e.statut,
        origine: e.origine,
        journal: e.journal,
        totalDebit: (e.lignes || []).reduce((s: number, x: any) => s + Number(x.montantDebit || 0), 0),
        totalCredit: (e.lignes || []).reduce((s: number, x: any) => s + Number(x.montantCredit || 0), 0),
        nbLignes: (e.lignes || []).length,
      })),
    };
  }

  async validateCompanyEcriture(
    cabinetTenantId: string,
    companyTenantId: string,
    ecritureId: string,
    actor?: { sub?: string; id?: string; email?: string },
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.ACCOUNTING_READ,
    );

    const actorHab = await this.resolveCabinetActorHabilitation(
      cabinetTenantId,
      companyTenantId,
      actor || {},
    );
    if (!['VALIDATION', 'SIGNATURE'].includes(actorHab.niveau)) {
      throw new ForbiddenException(
        `Votre habilitation cabinet (${actorHab.roleLabel} — ${actorHab.niveau}) ne permet pas la validation définitive. Soumettez cette écriture à un Collaborateur Senior ou un Associé.`,
      );
    }

    const ecriture = await (this.prisma as any).comptaEcriture.findFirst({
      where: { id: ecritureId, tenantId: companyTenantId },
      include: { lignes: true, journal: true },
    });
    if (!ecriture) {
      throw new NotFoundException('Écriture comptable introuvable pour ce dossier.');
    }
    if (ecriture.statut === 'VALIDEE') {
      return { message: 'Écriture déjà validée.', ecriture };
    }

    const totDebit = (ecriture.lignes || []).reduce((s: number, l: any) => s + Number(l.montantDebit || 0), 0);
    const totCredit = (ecriture.lignes || []).reduce((s: number, l: any) => s + Number(l.montantCredit || 0), 0);
    if (Math.abs(totDebit - totCredit) > 0.05 || (ecriture.lignes || []).length < 2) {
      throw new BadRequestException('Impossible de valider une écriture déséquilibrée ou incomplète.');
    }

    const codeJournal = ecriture.journal?.codeJournal || 'OD';
    const annee = new Date(ecriture.dateEcriture).getFullYear();
    let numEcriture = ecriture.numEcriture;
    if (!numEcriture) {
      const existingCount = await (this.prisma as any).comptaEcriture.count({
        where: {
          tenantId: companyTenantId,
          exerciceId: ecriture.exerciceId,
          journalId: ecriture.journalId,
          numEcriture: { not: null },
        },
      });
      numEcriture = `${codeJournal}-${annee}-${String(existingCount + 1).padStart(5, '0')}`;
    }

    const actorId = actor?.sub || actor?.id || cabinetTenantId;
    const updated = await (this.prisma as any).comptaEcriture.update({
      where: { id: ecriture.id },
      data: {
        statut: 'VALIDEE',
        numEcriture,
        modifiePar: actorId,
        versionVerrou: { increment: 1 },
      },
      include: {
        lignes: { include: { compte: true, compteAuxiliaire: true } },
        journal: true,
      },
    });

    await (this.prisma as any).comptaValidationHistorique
      .create({
        data: {
          ecritureId: ecriture.id,
          decision: 'VALIDEE',
          decidePar: actorId,
        },
      })
      .catch(() => {});

    const reverseSync = this.reverseSyncService
      ? await this.reverseSyncService
          .syncValidatedEcriture(companyTenantId, updated, actorId)
          .catch(() => ({ skipped: true, reason: 'ERROR', syncedModules: [] }))
      : { skipped: true, reason: 'NO_SERVICE', syncedModules: [] };

    return {
      message: `Écriture ${numEcriture} validée définitivement.`,
      ecriture: updated,
      reverseSync,
    };
  }

  /**
   * Feuilles Maîtresses de Révision par Cycles OHADA (Comparatif N vs N-1).
   */
  async getCompanyFeuillesMaitresses(cabinetTenantId: string, companyTenantId: string) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.ACCOUNTING_READ,
    );

    const exercices = await (this.prisma as any).comptaExercice.findMany({
      where: { tenantId: companyTenantId },
      orderBy: [{ dateDebut: 'desc' }],
      take: 2,
    });

    const exerciceN = exercices[0] || null;
    const exerciceN1 = exercices[1] || null;

    if (!exerciceN) {
      return { exerciceN: null, exerciceN1: null, cycles: [] };
    }

    const fetchLines = async (exerciceId?: string) => {
      if (!exerciceId) return [];
      return (this.prisma as any).comptaEcritureLigne.findMany({
        where: {
          ecriture: {
            tenantId: companyTenantId,
            exerciceId,
            statut: 'VALIDEE',
          },
        },
        include: {
          compte: { select: { numeroCompte: true, libelle: true } },
        },
      });
    };

    const [lignesN, lignesN1] = await Promise.all([
      fetchLines(exerciceN.id),
      fetchLines(exerciceN1?.id),
    ]);

    const CYCLES: Array<{
      code: string;
      label: string;
      prefixes: string[];
      sensNormal: 'D' | 'C';
    }> = [
      { code: 'CAPITAUX', label: 'Capitaux Propres & Dettes Financières (Cl. 1)', prefixes: ['1'], sensNormal: 'C' },
      { code: 'IMMOBILISATIONS', label: 'Immobilisations & Amortissements (Cl. 2)', prefixes: ['2'], sensNormal: 'D' },
      { code: 'STOCKS', label: 'Stocks & En-cours (Cl. 3)', prefixes: ['3'], sensNormal: 'D' },
      { code: 'FOURNISSEURS', label: 'Fournisseurs & Comptes Rattachés (40)', prefixes: ['40'], sensNormal: 'C' },
      { code: 'CLIENTS', label: 'Clients & Comptes Rattachés (41)', prefixes: ['41'], sensNormal: 'D' },
      { code: 'PERSONNEL', label: 'Personnel & Organismes Sociaux (42 / 43)', prefixes: ['42', '43'], sensNormal: 'C' },
      { code: 'ETAT_FISCALITE', label: 'État, TVA, IS & Impôts (44)', prefixes: ['44'], sensNormal: 'C' },
      { code: 'AUTRES_TIERS', label: 'Autres Tiers & Comptes de Régularisation (45-49)', prefixes: ['45', '46', '47', '48', '49'], sensNormal: 'D' },
      { code: 'TRESORERIE', label: 'Trésorerie, Banques & Caisses (Cl. 5)', prefixes: ['5'], sensNormal: 'D' },
      { code: 'CHARGES', label: 'Charges d’Exploitation & Financières (Cl. 6)', prefixes: ['6'], sensNormal: 'D' },
      { code: 'PRODUITS', label: 'Produits & Chiffre d’Affaires (Cl. 7)', prefixes: ['7'], sensNormal: 'C' },
    ];

    const matchCycle = (num: string) => {
      for (const c of CYCLES) {
        if (c.prefixes.some((p) => num.startsWith(p))) return c;
      }
      return null;
    };

    type AccEntry = { numeroCompte: string; libelle: string; soldeN: number; soldeN1: number };
    const cycleMap = new Map<
      string,
      {
        code: string;
        label: string;
        soldeN: number;
        soldeN1: number;
        nbLignesN: number;
        comptes: Map<string, AccEntry>;
      }
    >();
    for (const c of CYCLES) {
      cycleMap.set(c.code, {
        code: c.code,
        label: c.label,
        soldeN: 0,
        soldeN1: 0,
        nbLignesN: 0,
        comptes: new Map(),
      });
    }

    const accumulate = (rows: any[], field: 'soldeN' | 'soldeN1') => {
      for (const l of rows || []) {
        const num = String(l.compte?.numeroCompte || '');
        const c = matchCycle(num);
        if (!c) continue;
        const bucket = cycleMap.get(c.code)!;
        const d = Number(l.montantDebit || 0);
        const cr = Number(l.montantCredit || 0);
        const signed = c.sensNormal === 'D' ? d - cr : cr - d;
        bucket[field] += signed;
        if (field === 'soldeN') bucket.nbLignesN++;
        const acc = bucket.comptes.get(num) || {
          numeroCompte: num,
          libelle: l.compte?.libelle || num,
          soldeN: 0,
          soldeN1: 0,
        };
        acc[field] += signed;
        bucket.comptes.set(num, acc);
      }
    };

    accumulate(lignesN, 'soldeN');
    accumulate(lignesN1, 'soldeN1');

    const cycles = CYCLES.map((c) => {
      const b = cycleMap.get(c.code)!;
      const soldeN = Math.round(b.soldeN);
      const soldeN1 = Math.round(b.soldeN1);
      const variation = soldeN - soldeN1;
      const variationPct =
        soldeN1 !== 0 ? Math.round((variation / Math.abs(soldeN1)) * 1000) / 10 : null;
      const comptes = Array.from(b.comptes.values())
        .map((acc) => ({
          numeroCompte: acc.numeroCompte,
          libelle: acc.libelle,
          soldeN: Math.round(acc.soldeN),
          soldeN1: Math.round(acc.soldeN1),
          variation: Math.round(acc.soldeN - acc.soldeN1),
        }))
        .sort((x, y) => x.numeroCompte.localeCompare(y.numeroCompte));

      return {
        code: b.code,
        label: b.label,
        soldeN,
        soldeN1,
        variation,
        variationPct,
        nbLignesN: b.nbLignesN,
        comptes,
      };
    });

    return {
      exerciceN: { id: exerciceN.id, code: exerciceN.code, statut: exerciceN.statut },
      exerciceN1: exerciceN1
        ? { id: exerciceN1.id, code: exerciceN1.code, statut: exerciceN1.statut }
        : null,
      cycles,
    };
  }

  async getCompanyTax(cabinetTenantId: string, companyTenantId: string) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.TAX_READ,
    );

    const contribuable = await (this.prisma as any).taxContribuable.findFirst({
      where: { tenantId: companyTenantId },
    });

    if (!contribuable) {
      return {
        contribuable: null,
        declarationsTva: [],
        exercicesFiscaux: [],
      };
    }

    const [declarationsTva, exercicesFiscaux] = await Promise.all([
      (this.prisma as any).taxDeclarationTva.findMany({
        where: { taxContribuableId: contribuable.id },
        orderBy: { periode: 'desc' },
        take: 12,
      }),
      (this.prisma as any).taxExerciceFiscal.findMany({
        where: { taxContribuableId: contribuable.id },
        include: {
          calculIs: true,
          liasseFiscale: true,
        },
        orderBy: { dateFin: 'desc' },
        take: 5,
      }),
    ]);

    return {
      contribuable,
      declarationsTva,
      exercicesFiscaux,
    };
  }

  async viserCompanyLiasse(
    cabinetTenantId: string,
    companyTenantId: string,
    liasseId: string,
    actor?: { sub?: string; id?: string; email?: string },
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.TAX_READ,
    );

    const actorHab = await this.resolveCabinetActorHabilitation(
      cabinetTenantId,
      companyTenantId,
      actor || {},
    );
    if (actorHab.niveau !== 'SIGNATURE') {
      throw new ForbiddenException(
        `Le visa légal de la liasse fiscale est réservé au niveau SIGNATURE (Associé / Expert-Comptable). Votre niveau actuel : ${actorHab.roleLabel} (${actorHab.niveau}).`,
      );
    }

    const liasse = await (this.prisma as any).taxLiasseFiscale.findUnique({
      where: { id: liasseId },
      include: { exerciceFiscal: { include: { contribuable: true } } },
    });
    if (!liasse || liasse.exerciceFiscal?.contribuable?.tenantId !== companyTenantId) {
      throw new NotFoundException('Liasse fiscale introuvable pour ce dossier.');
    }

    const updated = await (this.prisma as any).taxLiasseFiscale.update({
      where: { id: liasseId },
      data: {
        valideParCabinet: true,
        statut: 'VALIDEE',
      },
    });

    return {
      message: 'Visa du cabinet apposé sur la liasse fiscale avec succès.',
      liasse: updated,
    };
  }

  async getCompanyPayroll(cabinetTenantId: string, companyTenantId: string) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.PAYROLL_READ,
    );

    const cycles = await (this.prisma as any).rhCyclePaie.findMany({
      where: { tenantId: companyTenantId },
      include: {
        bulletinsPaie: {
          select: {
            totalSalaireBrut: true,
            netAPayer: true,
            montantImpotSalaire: true,
            montantVpsPatronale: true,
            montantCnssSalariale: true,
            montantCnssPatronale: true,
          },
        },
      },
      orderBy: [{ annee: 'desc' }, { mois: 'desc' }],
      take: 12,
    });

    return {
      cycles: (cycles || []).map((c: any) => {
        const bulletins = c.bulletinsPaie || [];
        return {
          id: c.id,
          annee: c.annee,
          mois: c.mois,
          statut: c.statut,
          nombreBulletins: bulletins.length,
          totalBrut: bulletins.reduce((s: number, b: any) => s + Number(b.totalSalaireBrut || 0), 0),
          totalNet: bulletins.reduce((s: number, b: any) => s + Number(b.netAPayer || 0), 0),
          totalIts: bulletins.reduce((s: number, b: any) => s + Number(b.montantImpotSalaire || 0), 0),
          totalVps: bulletins.reduce((s: number, b: any) => s + Number(b.montantVpsPatronale || 0), 0),
          totalCnss: bulletins.reduce(
            (s: number, b: any) =>
              s + Number(b.montantCnssSalariale || 0) + Number(b.montantCnssPatronale || 0),
            0,
          ),
        };
      }),
    };
  }

  /**
   * Résout le collaborateur cabinet et son niveau d'habilitation effectif sur un dossier client
   * (habilitation spécifique au mandat prioritaire sur le niveau par défaut du rôle).
   */
  private async resolveCabinetActorHabilitation(
    cabinetTenantId: string,
    companyTenantId: string,
    actor: { sub?: string; id?: string; email?: string },
  ) {
    const entite = await this.prisma.cabinetEntite.findUnique({
      where: { tenantId: cabinetTenantId },
    });
    if (!entite) {
      return {
        entite: null,
        mandat: null,
        collaborateur: null,
        roleCode: 'ASSOCIE',
        roleLabel: 'Associé / Administrateur Cabinet',
        niveau: 'SIGNATURE' as 'CONSULTATION' | 'ANNOTATION' | 'VALIDATION' | 'SIGNATURE',
        collaborateurNom: actor.email || 'Administrateur Cabinet',
      };
    }

    const [mandat, collaborateur] = await Promise.all([
      this.prisma.cabinetClientMandat.findFirst({
        where: {
          cabinetEntiteId: entite.id,
          clientTenantId: companyTenantId,
          isDeleted: false,
        },
      }),
      this.prisma.cabinetCollaborateur.findFirst({
        where: {
          cabinetEntiteId: entite.id,
          isDeleted: false,
          OR: [
            ...(actor.sub || actor.id ? [{ userId: actor.sub || actor.id }] : []),
            ...(actor.email ? [{ email: actor.email }] : []),
          ],
        },
        include: {
          role: true,
          habilitations: { where: { isDeleted: false } },
        },
      }),
    ]);

    if (!collaborateur) {
      return {
        entite,
        mandat,
        collaborateur: null,
        roleCode: 'ASSOCIE',
        roleLabel: 'Associé / Administrateur Cabinet',
        niveau: 'SIGNATURE' as 'CONSULTATION' | 'ANNOTATION' | 'VALIDATION' | 'SIGNATURE',
        collaborateurNom: actor.email || 'Administrateur Cabinet',
      };
    }

    const habDossier = mandat
      ? collaborateur.habilitations.find((h) => h.cabinetClientMandatId === mandat.id)
      : null;

    const roleCode = (collaborateur.role?.code || 'COLLABORATEUR').toUpperCase();
    const isRestrictedRole = ['STAGIAIRE', 'COLLABORATEUR_JUNIOR', 'ASSISTANT'].includes(roleCode);

    if (isRestrictedRole && mandat && !habDossier) {
      throw new ForbiddenException(
        `Vous n'êtes pas habilité sur ce dossier client (${collaborateur.role?.libelle || roleCode}). ` +
          `Demandez à un Associé ou Chef de mission de vous affecter ce dossier dans Cabinet → Collaborateurs.`,
      );
    }

    const niveau = (habDossier?.niveauAcces ||
      collaborateur.role?.niveauHabilitationDefaut ||
      'CONSULTATION') as 'CONSULTATION' | 'ANNOTATION' | 'VALIDATION' | 'SIGNATURE';

    return {
      entite,
      mandat,
      collaborateur,
      roleCode,
      roleLabel: collaborateur.role?.libelle || 'Collaborateur Cabinet',
      niveau,
      collaborateurNom: collaborateur.nomPrenoms || actor.email || 'Collaborateur Cabinet',
    };
  }

  private buildPermissionsForCabinetNiveau(
    niveau: 'CONSULTATION' | 'ANNOTATION' | 'VALIDATION' | 'SIGNATURE',
  ): string[] {
    const readOnly = [
      'compta.read',
      'compta.plan.read',
      'compta.ecritures.read',
      'compta.grandlivre.read',
      'compta.balance.read',
      'compta.etats.read',
      'compta.audit.read',
      'fiscalite.read',
      'rh.read',
      'invoices.read',
      'payments.read',
      'clients.read',
      'ndf.read',
      'stock.read',
      'reports.read',
      'settings.read',
    ];

    if (niveau === 'CONSULTATION') {
      return readOnly;
    }

    // Stagiaire / Junior (ANNOTATION) : saisie brouillon & préparation, JAMAIS de validation définitive / clôture / visa
    const preparation = [
      ...readOnly,
      'compta.write',
      'compta.ecritures.write',
      'compta.lettrage.execute',
      'fiscalite.write',
      'rh.timesheets.manage',
      'rh.leaves.request',
    ];

    if (niveau === 'ANNOTATION') {
      return preparation;
    }

    // Senior (VALIDATION) : préparation + validation écritures, rapprochement, TVA/IS/FEC, calcul paie (hors clôture & visa liasse final)
    const validation = [
      ...preparation,
      'compta.plan.write',
      'compta.ecritures.validate',
      'compta.rapprochement.manage',
      'compta.etats.generate',
      'compta.fec.export',
      'fiscalite.tva.manage',
      'fiscalite.is.manage',
      'fiscalite.fec.export',
      'fiscalite.controles.manage',
      'rh.contracts.manage',
      'rh.leaves.validate',
      'rh.payroll.calculate',
      'rh.declarations.manage',
      'rh.accounting.export',
    ];

    if (niveau === 'VALIDATION') {
      return validation;
    }

    // Associé / Signataire (SIGNATURE) : tenue complète, clôture d'exercice, visa liasse & validation paie
    return [
      'manage:compta',
      'fiscalite.read',
      'fiscalite.write',
      'fiscalite.tva.manage',
      'fiscalite.is.manage',
      'fiscalite.liasse.manage',
      'fiscalite.fec.export',
      'fiscalite.controles.manage',
      'fiscalite.baremes.validate',
      'manage:rh',
      'invoices.read',
      'payments.read',
      'clients.read',
      'ndf.read',
      'stock.read',
      'reports.read',
      'settings.read',
    ];
  }

  /**
   * Mode Tenue de Dossier : bascule sécurisée d'un collaborateur cabinet
   * sur l'espace comptable/fiscal/paie d'une entreprise cliente qui a accordé FULL_MANAGEMENT,
   * avec permissions strictement bornées par son rôle et son habilitation sur le dossier (Associé / Senior / Junior / Stagiaire / Assistant).
   */
  async enterCompanyWorkspace(
    cabinetTenantId: string,
    companyTenantId: string,
    actor: { sub?: string; id?: string; email?: string },
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.FULL_MANAGEMENT,
    );

    if (!this.jwtService) {
      throw new BadRequestException(
        'Service de génération de session temporaire indisponible.',
      );
    }

    const company = await this.prisma.tenant.findUnique({
      where: { id: companyTenantId },
      select: { id: true, name: true, type: true },
    });
    if (!company) {
      throw new NotFoundException(CabinetMessages.INVALID_COMPANY);
    }

    const actorHab = await this.resolveCabinetActorHabilitation(
      cabinetTenantId,
      companyTenantId,
      actor,
    );

    const scopedPermissions = this.buildPermissionsForCabinetNiveau(actorHab.niveau);

    const payload = {
      sub: actor.sub || actor.id || cabinetTenantId,
      email: actor.email || 'cabinet@nexera.app',
      tenantId: company.id,
      tenantType: 'company',
      roles: [`CABINET_${actorHab.roleCode}`],
      permissions: scopedPermissions,
      actingAsCabinetTenantId: cabinetTenantId,
      actingCompanyName: company.name,
      actingCabinetRoleCode: actorHab.roleCode,
      actingCabinetRoleLabel: actorHab.roleLabel,
      actingCabinetNiveau: actorHab.niveau,
      actingCollaborateurNom: actorHab.collaborateurNom,
    };

    const accessToken = this.jwtService.sign(payload, { expiresIn: '2h' });
    const expiresAt = Date.now() + 2 * 60 * 60 * 1000;

    // 1. Traçabilité déontologique côté Cabinet
    try {
      if (actorHab.mandat && actorHab.collaborateur) {
        await (this.prisma as any).cabinetJournalAccesConfidentialite.create({
          data: {
            cabinetClientMandatId: actorHab.mandat.id,
            collaborateurId: actorHab.collaborateur.id,
            moduleConsulte: 'M3_COMPTABILITE',
            objetConsulte: `Mode Tenue Dossier — ${company.name} (${actorHab.roleLabel} / ${actorHab.niveau})`,
            actionEffectuee: 'ENTREE_MODE_TENUE_DOSSIER',
          },
        });
      }
    } catch {
      // Ne pas bloquer si le journal déontologique n'est pas initialisé
    }

    // 2. Traçabilité côté Entreprise (Journal d'Audit Comptable)
    try {
      await (this.prisma as any).comptaJournalAudit.create({
        data: {
          tenantId: company.id,
          utilisateurId: actor.sub || actor.id || cabinetTenantId,
          module: 'CABINET_TENUE',
          action: 'ENTREE_MODE_TENUE_DOSSIER',
          entiteType: 'Tenant',
          entiteId: company.id,
          detailsJson: {
            cabinetTenantId,
            collaborateurNom: actorHab.collaborateurNom,
            collaborateurEmail: actor.email || null,
            roleCabinet: actorHab.roleCode,
            roleLibelle: actorHab.roleLabel,
            niveauHabilitation: actorHab.niveau,
          },
        },
      });
    } catch {
      // Ne pas bloquer l'accès si le journal d'audit comptable n'est pas disponible
    }

    return {
      accessToken,
      expiresAt,
      company: {
        id: company.id,
        name: company.name,
      },
      actingAsCabinetTenantId: cabinetTenantId,
      actingCabinetRoleCode: actorHab.roleCode,
      actingCabinetRoleLabel: actorHab.roleLabel,
      actingCabinetNiveau: actorHab.niveau,
      actingCollaborateurNom: actorHab.collaborateurNom,
      permissions: scopedPermissions,
      roles: [`CABINET_${actorHab.roleCode}`],
    };
  }

  private async assertCabinetAccess(
    cabinetTenantId: string,
    companyTenantId: string,
    requiredPermission?: CabinetScopePermissionCode,
  ) {
    const link = await this.prisma.cabinetCompanyAccess.findUnique({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId,
          companyTenantId,
        },
      },
    });
    if (!link) {
      throw new NotFoundException(CabinetMessages.ACCESS_NOT_AUTHORIZED);
    }

    if (
      requiredPermission &&
      !normalizeCabinetLinkPermissions(link.permissions).includes(
        requiredPermission,
      )
    ) {
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.INVOICES_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_INVOICES_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.PAYMENTS_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_PAYMENTS_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.CLIENTS_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_CLIENTS_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.ACCOUNTING_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_ACCOUNTING_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.TAX_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_TAX_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.PAYROLL_READ) {
        throw new ForbiddenException(CabinetMessages.SCOPE_PAYROLL_DENIED);
      }
      if (requiredPermission === CABINET_SCOPE_PERMISSIONS.FULL_MANAGEMENT) {
        throw new ForbiddenException(CabinetMessages.SCOPE_FULL_MANAGEMENT_DENIED);
      }
      throw new ForbiddenException(CabinetMessages.SCOPE_INVOICES_DENIED);
    }

    return link;
  }

  // =========================================================================
  // ONBOARDING CLIENT INITIÉ PAR LE CABINET (V2.2)
  // =========================================================================

  async listClientInvitations(cabinetTenantId: string) {
    return (this.prisma as any).cabinetClientInvitation.findMany({
      where: { cabinetTenantId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  async createClientInvitation(
    cabinetTenantId: string,
    body: {
      companyName: string;
      contactName: string;
      contactEmail: string;
      ifu?: string;
      permissions?: string[];
    },
  ) {
    const companyName = String(body.companyName || '').trim();
    const contactName = String(body.contactName || '').trim();
    const contactEmail = String(body.contactEmail || '').trim().toLowerCase();
    if (!companyName || !contactName || !contactEmail) {
      throw new BadRequestException(
        'Le nom de l’entreprise, le nom du dirigeant et son e-mail sont requis.',
      );
    }

    const crypto = await import('crypto');
    const token = crypto.randomBytes(18).toString('hex');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 14);

    const invite = await (this.prisma as any).cabinetClientInvitation.create({
      data: {
        cabinetTenantId,
        companyName,
        contactName,
        contactEmail,
        ifu: body.ifu?.trim() || null,
        token,
        permissions: Array.isArray(body.permissions) ? body.permissions : [],
        statut: 'EN_ATTENTE',
        expiresAt,
      },
    });

    const inviteCodeObj = await this.getInviteCode(cabinetTenantId).catch(() => null);
    const onboardingPath = `/register?cabinetInvite=${token}${inviteCodeObj?.inviteCode ? `&code=${encodeURIComponent(inviteCodeObj.inviteCode)}` : ''}`;

    return {
      success: true,
      invitation: invite,
      onboardingPath,
      message: `Invitation d'onboarding générée pour ${companyName} (${contactEmail}). Transmettez le lien d'activation au dirigeant.`,
    };
  }
}
