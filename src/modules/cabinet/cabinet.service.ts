import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TenantType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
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
  constructor(private readonly prisma: PrismaService) {}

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
    userId?: string,
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.ACCOUNTING_READ,
    );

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
    const numEcriture =
      ecriture.numEcriture ||
      `${codeJournal}-${annee}-${String(Date.now()).slice(-5)}`;

    const updated = await (this.prisma as any).comptaEcriture.update({
      where: { id: ecriture.id },
      data: {
        statut: 'VALIDEE',
        numEcriture,
        validePar: userId || cabinetTenantId,
      },
    });

    await (this.prisma as any).comptaValidation
      .create({
        data: {
          ecritureId: ecriture.id,
          decision: 'VALIDEE',
          decidePar: userId || cabinetTenantId,
          commentaire: 'Validée par le cabinet comptable en révision',
        },
      })
      .catch(() => {});

    return {
      message: `Écriture ${numEcriture} validée définitivement.`,
      ecriture: updated,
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
  ) {
    await this.assertCabinetAccess(
      cabinetTenantId,
      companyTenantId,
      CABINET_SCOPE_PERMISSIONS.TAX_READ,
    );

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
      throw new ForbiddenException(CabinetMessages.SCOPE_INVOICES_DENIED);
    }

    return link;
  }
}
