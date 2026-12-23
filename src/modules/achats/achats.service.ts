import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { ComptaReverseSyncService } from '../comptabilite/moteur-regles/compta-reverse-sync.service';
import {
  CreatePurchaseInvoiceDto,
  CreatePurchasePaymentDto,
  CreateSupplierDto,
  UpdateSupplierDto,
} from './dto/achats.dto';

@Injectable()
export class AchatsService {
  private readonly logger = new Logger(AchatsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly reverseSyncService?: ComptaReverseSyncService,
  ) {}

  // =========================================================================
  // 1. FOURNISSEURS (COMPTE 401)
  // =========================================================================
  private async generateSupplierCode(tenantId: string): Promise<string> {
    const count = await (this.prisma as any).supplier.count({
      where: { tenantId },
    });
    for (let i = 1; i <= 50; i++) {
      const candidate = `FRN-${String(count + i).padStart(4, '0')}`;
      const exists = await (this.prisma as any).supplier.findFirst({
        where: { tenantId, code: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
    }
    return `FRN-${String(Date.now()).slice(-4)}`;
  }

  async listSuppliers(
    tenantId: string,
    params?: { search?: string; activeOnly?: boolean },
  ) {
    if (this.reverseSyncService && tenantId) {
      await this.reverseSyncService.ensureTenantSynced(tenantId, 'SYSTEM_ACHATS_SYNC');
    }
    const where: any = { tenantId };
    if (params?.activeOnly) where.isActive = true;
    if (params?.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { code: { contains: q, mode: 'insensitive' } },
        { ifu: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
      ];
    }

    const suppliers = await (this.prisma as any).supplier.findMany({
      where,
      include: {
        invoices: {
          where: { status: { not: 'CANCELLED' } },
          select: { netAPayer: true, amountPaid: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return (suppliers || []).map((s: any) => {
      const totalFacture = (s.invoices || []).reduce(
        (sum: number, inv: any) => sum + Number(inv.netAPayer || 0),
        0,
      );
      const totalPaye = (s.invoices || []).reduce(
        (sum: number, inv: any) => sum + Number(inv.amountPaid || 0),
        0,
      );
      return {
        ...s,
        invoicesCount: (s.invoices || []).length,
        totalFacture,
        soldeDu: Math.max(0, Math.round((totalFacture - totalPaye) * 100) / 100),
      };
    });
  }

  async createSupplier(tenantId: string, dto: CreateSupplierDto) {
    const ifuClean = dto.ifu?.trim() || null;
    if (ifuClean && !/^\d{13}$/.test(ifuClean)) {
      throw new BadRequestException(
        'Le numéro IFU fournisseur doit comporter exactement 13 chiffres (ou être laissé vide si non immatriculé).',
      );
    }

    const code = dto.code?.trim() || (await this.generateSupplierCode(tenantId));

    return (this.prisma as any).supplier.create({
      data: {
        tenantId,
        code,
        name: dto.name.trim(),
        ifu: ifuClean,
        rccm: dto.rccm?.trim() || null,
        email: dto.email?.trim() || null,
        phone: dto.phone?.trim() || null,
        address: dto.address?.trim() || null,
        country: dto.country?.trim() || 'BJ',
        category: dto.category || 'MARCHANDISES',
        compteComptable: dto.compteComptable?.trim() || '401100',
        paymentTermDays: dto.paymentTermDays ?? 30,
        bankIban: dto.bankIban?.trim() || null,
        notes: dto.notes?.trim() || null,
      },
    });
  }

  async updateSupplier(tenantId: string, id: string, dto: UpdateSupplierDto) {
    const existing = await (this.prisma as any).supplier.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Fournisseur introuvable.');
    }

    if (dto.ifu !== undefined && dto.ifu.trim() && !/^\d{13}$/.test(dto.ifu.trim())) {
      throw new BadRequestException(
        'Le numéro IFU fournisseur doit comporter exactement 13 chiffres.',
      );
    }

    return (this.prisma as any).supplier.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.ifu !== undefined && { ifu: dto.ifu.trim() || null }),
        ...(dto.rccm !== undefined && { rccm: dto.rccm.trim() || null }),
        ...(dto.email !== undefined && { email: dto.email.trim() || null }),
        ...(dto.phone !== undefined && { phone: dto.phone.trim() || null }),
        ...(dto.address !== undefined && { address: dto.address.trim() || null }),
        ...(dto.country !== undefined && { country: dto.country.trim() || 'BJ' }),
        ...(dto.category !== undefined && { category: dto.category }),
        ...(dto.compteComptable !== undefined && {
          compteComptable: dto.compteComptable.trim() || '401100',
        }),
        ...(dto.paymentTermDays !== undefined && {
          paymentTermDays: dto.paymentTermDays,
        }),
        ...(dto.bankIban !== undefined && { bankIban: dto.bankIban.trim() || null }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...(dto.notes !== undefined && { notes: dto.notes.trim() || null }),
      },
    });
  }

  async deactivateSupplier(tenantId: string, id: string) {
    const existing = await (this.prisma as any).supplier.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Fournisseur introuvable.');
    }
    await (this.prisma as any).supplier.update({
      where: { id },
      data: { isActive: false },
    });
    return { success: true, message: `Fournisseur « ${existing.name} » désactivé.` };
  }

  // =========================================================================
  // 2. FACTURES D'ACHAT (TVA DÉDUCTIBLE, AIB OPÉRÉE & JOURNAL ACH)
  // =========================================================================
  private computeAibRate(
    hasIfu: boolean,
    nature: string,
    applyAib: boolean,
    explicitRate?: number,
  ): number {
    if (!applyAib) return 0;
    if (explicitRate !== undefined) return explicitRate;
    // CGI Bénin Art. 132 : 5% si non immatriculé IFU, 3% prestations de services IFU, 1% achats/travaux IFU
    if (!hasIfu) return 5;
    if (nature === 'SERVICES') return 3;
    return 1;
  }

  private async generateInternalNumber(tenantId: string, year: number): Promise<string> {
    const prefix = `ACH-${year}-`;
    const count = await (this.prisma as any).purchaseInvoice.count({
      where: { tenantId, internalNumber: { startsWith: prefix } },
    });
    for (let i = 1; i <= 50; i++) {
      const candidate = `${prefix}${String(count + i).padStart(5, '0')}`;
      const exists = await (this.prisma as any).purchaseInvoice.findFirst({
        where: { tenantId, internalNumber: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
    }
    return `${prefix}${String(Date.now()).slice(-5)}`;
  }

  async listPurchaseInvoices(
    tenantId: string,
    params?: { supplierId?: string; status?: string; search?: string },
  ) {
    if (this.reverseSyncService && tenantId) {
      await this.reverseSyncService.ensureTenantSynced(tenantId, 'SYSTEM_ACHATS_SYNC');
    }
    const where: any = { tenantId };
    if (params?.supplierId) where.supplierId = params.supplierId;
    if (params?.status && params.status !== 'ALL') where.status = params.status;
    if (params?.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { internalNumber: { contains: q, mode: 'insensitive' } },
        { supplierInvoiceRef: { contains: q, mode: 'insensitive' } },
        { supplier: { name: { contains: q, mode: 'insensitive' } } },
      ];
    }

    return (this.prisma as any).purchaseInvoice.findMany({
      where,
      include: {
        supplier: {
          select: { id: true, code: true, name: true, ifu: true, compteComptable: true },
        },
        lines: true,
        payments: { orderBy: { paymentDate: 'desc' } },
      },
      orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async getPurchaseInvoice(tenantId: string, id: string) {
    const inv = await (this.prisma as any).purchaseInvoice.findFirst({
      where: { id, tenantId },
      include: {
        supplier: true,
        lines: true,
        payments: { orderBy: { paymentDate: 'desc' } },
      },
    });
    if (!inv) {
      throw new NotFoundException('Facture d’achat introuvable.');
    }
    return inv;
  }

  async createPurchaseInvoice(
    tenantId: string,
    userId: string | null,
    dto: CreatePurchaseInvoiceDto,
  ) {
    const supplier = await (this.prisma as any).supplier.findFirst({
      where: { id: dto.supplierId, tenantId },
    });
    if (!supplier) {
      throw new NotFoundException('Fournisseur introuvable.');
    }

    const issueDate = new Date(dto.issueDate);
    const dueDate = dto.dueDate
      ? new Date(dto.dueDate)
      : new Date(issueDate.getTime() + (supplier.paymentTermDays ?? 30) * 24 * 3600 * 1000);

    const nature = dto.nature || (supplier.category === 'SERVICES' ? 'SERVICES' : 'BIENS');
    const tvaDeductible = dto.tvaDeductible !== false;
    const applyAib = dto.applyAib !== false;

    const computedLines = dto.lines.map((l) => {
      const tvaRate = l.tvaRate !== undefined ? Number(l.tvaRate) : 18;
      const totalHt = Math.round(Number(l.quantity) * Number(l.unitPriceHt) * 100) / 100;
      const totalTva = Math.round(((totalHt * tvaRate) / 100) * 100) / 100;
      const totalTtc = Math.round((totalHt + totalTva) * 100) / 100;
      return {
        description: l.description.trim(),
        quantity: Number(l.quantity),
        unitPriceHt: Number(l.unitPriceHt),
        tvaRate,
        accountNumber:
          l.accountNumber?.trim() || (nature === 'SERVICES' ? '622000' : '601100'),
        totalHt,
        totalTva,
        totalTtc,
      };
    });

    const totalHt = Math.round(computedLines.reduce((s, l) => s + l.totalHt, 0) * 100) / 100;
    const totalTva = Math.round(computedLines.reduce((s, l) => s + l.totalTva, 0) * 100) / 100;
    const totalTtc = Math.round((totalHt + totalTva) * 100) / 100;

    const aibRate = this.computeAibRate(Boolean(supplier.ifu), nature, applyAib, dto.aibRate);
    const aibAmount = Math.round(((totalHt * aibRate) / 100) * 100) / 100;
    const netAPayer = Math.max(0, Math.round((totalTtc - aibAmount) * 100) / 100);
    const internalNumber = await this.generateInternalNumber(tenantId, issueDate.getFullYear());

    return (this.prisma as any).purchaseInvoice.create({
      data: {
        tenantId,
        supplierId: supplier.id,
        internalNumber,
        supplierInvoiceRef: dto.supplierInvoiceRef.trim(),
        issueDate,
        dueDate,
        nature,
        status: 'DRAFT',
        currency: dto.currency || 'XOF',
        totalHt,
        totalTva,
        tvaDeductible,
        aibRate,
        aibAmount,
        totalTtc,
        netAPayer,
        amountPaid: 0,
        notes: dto.notes?.trim() || null,
        createdBy: userId,
        lines: { create: computedLines },
      },
      include: {
        supplier: true,
        lines: true,
        payments: true,
      },
    });
  }

  /**
   * Validation définitive d'une facture d'achat :
   * 1. Passe le statut à VALIDATED
   * 2. Alimente Fiscalité (TVA déductible + AIB opérée CGI Art. 132)
   * 3. Génère l'écriture comptable équilibrée sur le journal ACH (60x + 445 / 401 + 447)
   */
  async validatePurchaseInvoice(tenantId: string, id: string, userId: string | null) {
    const invoice = await this.getPurchaseInvoice(tenantId, id);
    if (invoice.status !== 'DRAFT') {
      throw new BadRequestException(
        `Cette facture d’achat est déjà au statut « ${invoice.status} » et ne peut plus être validée.`,
      );
    }

    let accountingEntryId: string | null = null;
    let fiscalSynced = false;

    // 1. Intégration Fiscalité (TVA déductible + AIB opérée)
    try {
      const contribuable = await (this.prisma as any).taxContribuable?.findFirst({
        where: { tenantId },
      });
      if (contribuable) {
        const issueDate = new Date(invoice.issueDate);
        const periode = `${issueDate.getFullYear()}-${String(issueDate.getMonth() + 1).padStart(2, '0')}`;

        const evt = await (this.prisma as any).taxEvenementSource.create({
          data: {
            taxContribuableId: contribuable.id,
            moduleOrigine: 'ACHATS',
            referenceOrigine: invoice.internalNumber,
            dateEvenement: issueDate,
            montantHt: invoice.totalHt,
            montantTva: invoice.tvaDeductible ? invoice.totalTva : 0,
            natureFiscale: invoice.tvaDeductible ? 'ACHAT_DEDUCTIBLE' : 'ACHAT_NON_DEDUCTIBLE',
          },
        });

        // AIB opérée sur fournisseur
        if (invoice.aibAmount > 0) {
          const natureOperation = !invoice.supplier?.ifu
            ? 'ACHAT_NON_IMMATRICULE'
            : invoice.nature === 'SERVICES'
              ? 'PRESTATION_SERVICE_IFU'
              : 'ACHAT_COMMERCIAL_IFU';

          await (this.prisma as any).taxRetenueAib.create({
            data: {
              taxContribuableId: contribuable.id,
              evenementSourceId: evt.id,
              natureOperation,
              tauxApplique: invoice.aibRate,
              base: invoice.totalHt,
              montantRetenu: invoice.aibAmount,
              periodeDeclarative: periode,
              imputableIs: false, // AIB opérée à reverser à la DGI avant le 10
            },
          });
        }

        // TVA déductible sur déclaration TVA ouverte de la période
        if (invoice.tvaDeductible && invoice.totalTva > 0) {
          const declTva = await (this.prisma as any).taxDeclarationTva?.findFirst({
            where: {
              taxContribuableId: contribuable.id,
              periode,
              statut: { in: ['BROUILLON', 'OUVERTE'] },
            },
          });
          if (declTva) {
            const newDed = Number(declTva.tvaDeductible || 0) + Number(invoice.totalTva);
            const coll = Number(declTva.tvaCollectee || 0);
            const creditAnt = Number(declTva.creditTvaAnterieur || 0);
            const diff = coll - newDed - creditAnt;
            await (this.prisma as any).taxDeclarationTva.update({
              where: { id: declTva.id },
              data: {
                tvaDeductible: Math.round(newDed * 100) / 100,
                tvaNetteAPayer: diff > 0 ? Math.round(diff * 100) / 100 : 0,
                creditTvaAReporter: diff < 0 ? Math.round(Math.abs(diff) * 100) / 100 : 0,
              },
            });
          }
        }
        fiscalSynced = true;
      }
    } catch (err: any) {
      this.logger.warn(`[Achats -> Fiscalité] Synchronisation ignorée : ${err?.message}`);
    }

    // 2. Intégration Comptabilité (Journal ACH — écriture équilibrée en file de validation)
    try {
      const issueDate = new Date(invoice.issueDate);
      const exercice = await (this.prisma as any).comptaExercice?.findFirst({
        where: {
          tenantId,
          statut: 'OUVERT',
          dateDebut: { lte: issueDate },
          dateFin: { gte: issueDate },
        },
      });
      if (exercice) {
        const [periode, journal] = await Promise.all([
          (this.prisma as any).comptaPeriode?.findFirst({
            where: {
              exerciceId: exercice.id,
              dateDebut: { lte: issueDate },
              dateFin: { gte: issueDate },
            },
          }),
          (this.prisma as any).comptaJournal?.findFirst({
            where: { tenantId, codeJournal: { in: ['ACH', 'AC', 'OD'] } },
            orderBy: { codeJournal: 'asc' },
          }),
        ]);

        if (periode && journal) {
          const findAccount = async (prefixes: string[]) => {
            for (const p of prefixes) {
              const acc = await (this.prisma as any).comptaCompte?.findFirst({
                where: {
                  tenantId,
                  numeroCompte: { startsWith: p },
                  imputable: true,
                },
                orderBy: { numeroCompte: 'asc' },
              });
              if (acc) return acc;
            }
            return null;
          };

          const chargeAcc = await findAccount([
            invoice.lines?.[0]?.accountNumber?.slice(0, 3) || '601',
            '601',
            '605',
            '622',
            '60',
          ]);
          const tvaAcc =
            invoice.tvaDeductible && invoice.totalTva > 0
              ? await findAccount(['4452', '4451', '445'])
              : null;
          const supplierAcc = await findAccount([
            invoice.supplier?.compteComptable || '4011',
            '401',
          ]);
          const aibAcc =
            invoice.aibAmount > 0 ? await findAccount(['4478', '447', '442']) : null;

          if (chargeAcc && supplierAcc) {
            const lignesData: any[] = [];
            let ordre = 1;

            // Débit Charge HT (ou TTC si TVA non déductible)
            const debitCharge =
              tvaAcc && invoice.tvaDeductible ? invoice.totalHt : invoice.totalTtc;
            lignesData.push({
              ordre: ordre++,
              compteId: chargeAcc.id,
              libelleLigne: `Achat ${invoice.supplier?.name || ''} — ${invoice.supplierInvoiceRef}`,
              montantDebit: debitCharge,
              montantCredit: 0,
            });

            if (tvaAcc && invoice.tvaDeductible && invoice.totalTva > 0) {
              lignesData.push({
                ordre: ordre++,
                compteId: tvaAcc.id,
                libelleLigne: `TVA déductible — ${invoice.supplierInvoiceRef}`,
                montantDebit: invoice.totalTva,
                montantCredit: 0,
              });
            }

            if (aibAcc && invoice.aibAmount > 0) {
              lignesData.push({
                ordre: ordre++,
                compteId: aibAcc.id,
                libelleLigne: `Retenue AIB opérée (${invoice.aibRate}%) — ${invoice.supplier?.name || ''}`,
                montantDebit: 0,
                montantCredit: invoice.aibAmount,
              });
              lignesData.push({
                ordre: ordre++,
                compteId: supplierAcc.id,
                libelleLigne: `Fournisseur ${invoice.supplier?.name || ''} (Net à payer)`,
                montantDebit: 0,
                montantCredit: invoice.netAPayer,
              });
            } else {
              lignesData.push({
                ordre: ordre++,
                compteId: supplierAcc.id,
                libelleLigne: `Fournisseur ${invoice.supplier?.name || ''} — ${invoice.supplierInvoiceRef}`,
                montantDebit: 0,
                montantCredit: invoice.totalTtc,
              });
            }

            const createdEntry = await (this.prisma as any).comptaEcriture.create({
              data: {
                tenantId,
                exerciceId: exercice.id,
                periodeId: periode.id,
                journalId: journal.id,
                dateEcriture: issueDate,
                refPiece: invoice.supplierInvoiceRef,
                datePiece: issueDate,
                libelle: `Facture d'achat ${invoice.internalNumber} — ${invoice.supplier?.name || ''}`,
                statut: 'EN_ATTENTE_VALIDATION',
                origine: 'MANUELLE',
                saisiPar: userId || tenantId,
                creePar: userId || tenantId,
                lignes: { create: lignesData },
              },
            });
            accountingEntryId = createdEntry.id;
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`[Achats -> Comptabilité] Génération écriture ignorée : ${err?.message}`);
    }

    const updated = await (this.prisma as any).purchaseInvoice.update({
      where: { id: invoice.id },
      data: {
        status: 'VALIDATED',
        accountingEntryId,
      },
      include: {
        supplier: true,
        lines: true,
        payments: true,
      },
    });

    return {
      success: true,
      message: `Facture d'achat ${updated.internalNumber} validée.${accountingEntryId ? ' Écriture transmise en Comptabilité (journal ACH).' : ''}${fiscalSynced ? ' Fiscalité (TVA/AIB) mise à jour.' : ''}`,
      invoice: updated,
      accountingEntryId,
      fiscalSynced,
    };
  }

  async cancelPurchaseInvoice(tenantId: string, id: string) {
    const invoice = await this.getPurchaseInvoice(tenantId, id);
    if (invoice.amountPaid > 0) {
      throw new BadRequestException(
        'Impossible d’annuler une facture d’achat ayant déjà fait l’objet d’un règlement.',
      );
    }
    const updated = await (this.prisma as any).purchaseInvoice.update({
      where: { id: invoice.id },
      data: { status: 'CANCELLED' },
    });
    return {
      success: true,
      message: `Facture d'achat ${invoice.internalNumber} annulée.`,
      invoice: updated,
    };
  }

  async generateStockReceipt(
    tenantId: string,
    invoiceId: string,
    userId: string | null,
  ) {
    const invoice = await this.getPurchaseInvoice(tenantId, invoiceId);
    if (!['VALIDATED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status)) {
      throw new BadRequestException(
        'Validez d’abord cette facture d’achat avant de générer l’entrée de stock.',
      );
    }

    const existingMovement = await (this.prisma as any).stockMovement.findFirst({
      where: {
        tenantId,
        reference: invoice.internalNumber,
        movementType: 'IN_SUPPLIER',
        status: { not: 'cancelled' },
      },
    });
    if (existingMovement) {
      throw new BadRequestException(
        `Une entrée de stock (${existingMovement.number}) existe déjà pour cette facture d'achat.`,
      );
    }

    const warehouse = await (this.prisma as any).warehouse.findFirst({
      where: { tenantId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (!warehouse) {
      throw new BadRequestException(
        'Aucun entrepôt actif trouvé. Créez d’abord un entrepôt dans Stocks → Entrepôts.',
      );
    }

    const lines = invoice.lines || [];
    if (lines.length === 0) {
      throw new BadRequestException('Cette facture ne contient aucune ligne à réceptionner.');
    }

    const stockLinesToCreate: Array<{
      tenantId: string;
      stockItemId: string;
      qtyPlanned: number;
      qtyActual: number;
      unitCost: number;
      totalCost: number;
    }> = [];

    for (const line of lines) {
      const desc = String(line.description || 'Article acheté').trim();
      let stockItem = await (this.prisma as any).stockItem.findFirst({
        where: {
          tenantId,
          commercialItem: {
            name: { equals: desc, mode: 'insensitive' },
          },
        },
      });

      if (!stockItem) {
        let catalogItem = await (this.prisma as any).catalogItem.findFirst({
          where: {
            tenantId,
            name: { equals: desc, mode: 'insensitive' },
          },
        });
        if (!catalogItem) {
          catalogItem = await (this.prisma as any).catalogItem.create({
            data: {
              tenantId,
              name: desc.slice(0, 120),
              sku: `ACH-${Date.now().toString(36).toUpperCase().slice(-5)}-${Math.floor(Math.random() * 90 + 10)}`,
              type: 'product',
              unitPriceHt: Number(line.unitPriceHt || 0),
              unit: 'unité',
              isActive: true,
            },
          });
        }
        stockItem = await (this.prisma as any).stockItem.upsert({
          where: { commercialItemId: catalogItem.id },
          update: {},
          create: {
            tenantId,
            commercialItemId: catalogItem.id,
            storageUnit: catalogItem.unit || 'unité',
            defaultWarehouseId: warehouse.id,
            currentCmup: Number(line.unitPriceHt || 0),
          },
        });
      }

      const qty = Math.max(0.01, Number(line.quantity || 1));
      const unitCost = Math.max(0, Number(line.unitPriceHt || 0));
      stockLinesToCreate.push({
        tenantId,
        stockItemId: stockItem.id,
        qtyPlanned: qty,
        qtyActual: qty,
        unitCost,
        totalCost: Math.round(qty * unitCost * 100) / 100,
      });
    }

    const movementNumber = `REC-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
    const movement = await (this.prisma as any).stockMovement.create({
      data: {
        tenantId,
        number: movementNumber,
        movementType: 'IN_SUPPLIER',
        status: 'draft',
        warehouseId: warehouse.id,
        movementDate: new Date(),
        reference: invoice.internalNumber,
        supplierId: invoice.supplierId,
        notes: `Entrée de stock générée depuis la facture d'achat ${invoice.internalNumber} (${invoice.supplier?.name || 'Fournisseur'})`,
        createdBy: userId || tenantId,
        lines: { create: stockLinesToCreate },
      },
      include: { lines: true, warehouse: true },
    });

    return {
      success: true,
      movement,
      message: `Bon d'entrée de stock ${movement.number} généré en brouillon dans « ${warehouse.name} » (${stockLinesToCreate.length} ligne(s)). Validez-le dans Stocks → Mouvements.`,
    };
  }

  // =========================================================================
  // 3. RÈGLEMENTS FOURNISSEURS (CONTRÔLE PLAFOND ESPÈCES 100 000 FCFA)
  // =========================================================================
  async recordPayment(
    tenantId: string,
    invoiceId: string,
    userId: string | null,
    dto: CreatePurchasePaymentDto,
  ) {
    const invoice = await this.getPurchaseInvoice(tenantId, invoiceId);
    if (!['VALIDATED', 'PARTIALLY_PAID'].includes(invoice.status)) {
      throw new BadRequestException(
        'Seule une facture d’achat validée ou partiellement payée peut recevoir un règlement.',
      );
    }

    if (dto.method === 'ESPECES' && Number(dto.amount) >= 100000) {
      throw new BadRequestException(
        'Plafond légal CGI Bénin : tout règlement fournisseur ≥ 100 000 FCFA doit être effectué par virement, chèque ou Mobile Money traçable.',
      );
    }

    const remaining = Math.max(
      0,
      Math.round((Number(invoice.netAPayer) - Number(invoice.amountPaid)) * 100) / 100,
    );
    if (Number(dto.amount) > remaining + 0.01) {
      throw new BadRequestException(
        `Le montant saisi (${dto.amount} FCFA) dépasse le solde restant dû (${remaining} FCFA).`,
      );
    }

    const payment = await (this.prisma as any).purchasePayment.create({
      data: {
        tenantId,
        purchaseInvoiceId: invoice.id,
        paymentDate: new Date(dto.paymentDate),
        amount: Number(dto.amount),
        method: dto.method,
        reference: dto.reference?.trim() || null,
        notes: dto.notes?.trim() || null,
        createdBy: userId,
      },
    });

    const newAmountPaid =
      Math.round((Number(invoice.amountPaid) + Number(dto.amount)) * 100) / 100;
    const newStatus =
      newAmountPaid >= Number(invoice.netAPayer) - 0.01 ? 'PAID' : 'PARTIALLY_PAID';

    const updatedInvoice = await (this.prisma as any).purchaseInvoice.update({
      where: { id: invoice.id },
      data: {
        amountPaid: newAmountPaid,
        status: newStatus,
      },
      include: { supplier: true, lines: true, payments: true },
    });

    // Liaison automatique Comptabilité & Trésorerie : Débit 4011 / Crédit 521 (ou 571 si Espèces)
    let accountingEntryId: string | null = null;
    try {
      const payDate = new Date(dto.paymentDate);
      const exercice = await (this.prisma as any).comptaExercice?.findFirst({
        where: {
          tenantId,
          statut: 'OUVERT',
          dateDebut: { lte: payDate },
          dateFin: { gte: payDate },
        },
      });
      if (exercice) {
        const isCash = dto.method === 'ESPECES';
        const [periode, journal] = await Promise.all([
          (this.prisma as any).comptaPeriode?.findFirst({
            where: {
              exerciceId: exercice.id,
              dateDebut: { lte: payDate },
              dateFin: { gte: payDate },
            },
          }),
          (this.prisma as any).comptaJournal?.findFirst({
            where: {
              tenantId,
              codeJournal: { in: isCash ? ['CA', 'CAI', 'BQ', 'OD'] : ['BQ', 'BNQ', 'BAN', 'OD'] },
            },
            orderBy: { codeJournal: 'asc' },
          }),
        ]);
        if (periode && journal) {
          const findAcc = async (prefixes: string[]) => {
            for (const p of prefixes) {
              const acc = await (this.prisma as any).comptaCompte?.findFirst({
                where: { tenantId, numeroCompte: { startsWith: p }, imputable: true },
                orderBy: { numeroCompte: 'asc' },
              });
              if (acc) return acc;
            }
            return null;
          };
          const supplierAcc = await findAcc([invoice.supplier?.compteComptable || '4011', '401']);
          const tresoAcc = await findAcc(isCash ? ['571', '57'] : ['521', '52', '53', '571']);
          if (supplierAcc && tresoAcc) {
            const amountNum = Math.round(Number(dto.amount) * 100) / 100;
            const entry = await (this.prisma as any).comptaEcriture.create({
              data: {
                tenantId,
                exerciceId: exercice.id,
                periodeId: periode.id,
                journalId: journal.id,
                dateEcriture: payDate,
                refPiece: dto.reference?.trim() || invoice.internalNumber,
                datePiece: payDate,
                libelle: `Règlement fournisseur ${invoice.supplier?.name || ''} — ${invoice.internalNumber} (${dto.method})`,
                statut: 'EN_ATTENTE_VALIDATION',
                origine: 'MANUELLE',
                saisiPar: userId || tenantId,
                creePar: userId || tenantId,
                lignes: {
                  create: [
                    {
                      ordre: 1,
                      compteId: supplierAcc.id,
                      libelleLigne: `Règlement ${invoice.supplier?.name || ''} — ${invoice.supplierInvoiceRef}`,
                      montantDebit: amountNum,
                      montantCredit: 0,
                    },
                    {
                      ordre: 2,
                      compteId: tresoAcc.id,
                      libelleLigne: `Décaissement ${dto.method} — ${invoice.internalNumber}`,
                      montantDebit: 0,
                      montantCredit: amountNum,
                    },
                  ],
                },
              },
            });
            accountingEntryId = entry.id;
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`Écriture règlement fournisseur ignorée : ${err?.message || err}`);
    }

    return {
      success: true,
      message:
        newStatus === 'PAID'
          ? `Règlement enregistré : facture ${invoice.internalNumber} soldée${accountingEntryId ? ' et écriture comptable générée' : ''}.`
          : `Règlement partiel de ${Number(dto.amount).toLocaleString('fr-FR')} FCFA enregistré${accountingEntryId ? ' (écriture comptable générée)' : ''}.`,
      payment,
      invoice: updatedInvoice,
      accountingEntryId,
    };
  }

  // =========================================================================
  // 4. SYNTHÈSE KPI ACHATS & DETTES FOURNISSEURS (401)
  // =========================================================================
  async getSummary(tenantId: string) {
    const [suppliersCount, invoices] = await Promise.all([
      (this.prisma as any).supplier.count({ where: { tenantId, isActive: true } }),
      (this.prisma as any).purchaseInvoice.findMany({
        where: { tenantId, status: { not: 'CANCELLED' } },
        select: {
          status: true,
          dueDate: true,
          totalHt: true,
          totalTva: true,
          tvaDeductible: true,
          aibAmount: true,
          totalTtc: true,
          netAPayer: true,
          amountPaid: true,
        },
      }),
    ]);

    const now = Date.now();
    let totalAchatsHt = 0;
    let totalTvaDeductible = 0;
    let totalAibOperee = 0;
    let dettesFournisseurs = 0;
    let montantEchu = 0;
    let facturesEchuesCount = 0;
    let brouillonsCount = 0;

    for (const inv of invoices || []) {
      if (inv.status === 'DRAFT') {
        brouillonsCount++;
        continue;
      }
      totalAchatsHt += Number(inv.totalHt || 0);
      if (inv.tvaDeductible) totalTvaDeductible += Number(inv.totalTva || 0);
      totalAibOperee += Number(inv.aibAmount || 0);
      const restant = Math.max(0, Number(inv.netAPayer || 0) - Number(inv.amountPaid || 0));
      dettesFournisseurs += restant;
      if (restant > 0 && new Date(inv.dueDate).getTime() < now) {
        montantEchu += restant;
        facturesEchuesCount++;
      }
    }

    return {
      suppliersCount,
      invoicesCount: (invoices || []).length,
      brouillonsCount,
      totalAchatsHt: Math.round(totalAchatsHt),
      totalTvaDeductible: Math.round(totalTvaDeductible),
      totalAibOperee: Math.round(totalAibOperee),
      dettesFournisseurs: Math.round(dettesFournisseurs),
      montantEchu: Math.round(montantEchu),
      facturesEchuesCount,
    };
  }
}
