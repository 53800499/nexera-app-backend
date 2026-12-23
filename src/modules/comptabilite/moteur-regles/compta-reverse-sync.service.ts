import { Injectable, Logger } from '@nestjs/common';
import { ClientType, PaymentMethod } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { AuditService } from '../etats-financiers/audit.service';
import { InvoiceStatus } from '../../invoices/enums/invoice-status.enum';
import { InvoiceType } from '../../invoices/enums/invoice-type.enum';
import { roundDownCent } from '../../../shared/utils/invoice-calculator';

export interface ReverseSyncSummary {
  skipped: boolean;
  reason?: string;
  syncedModules: Array<{
    module: string;
    action: string;
    entityId?: string;
    amount?: number;
  }>;
}

const NON_SYNC_ORIGINS = new Set(['MOTEUR_REGLES', 'M4', 'M5', 'M7']);
const AUTO_REF_PREFIXES = ['CAISSE-', 'PAY-ACH-', 'CESS-', 'DOT-'];

/**
 * Synchronisation inverse Comptabilité -> Modules opérationnels (anti-boucle & idempotente).
 * Exécutée lors de la validation définitive (statut = VALIDEE) d'une écriture manuelle/importée :
 *  1. Débit 52x/53x/57x + Crédit 411x  -> Encaissement Client (Payment + imputation facture)
 *  2. Débit 401x + Crédit 52x/53x/57x  -> Décaissement Fournisseur (PurchasePayment + facture achat)
 *  3. Mouvement 57x / 53x              -> Journal de Caisse / Mobile Money ouvert (CashRegisterMovement)
 *  4. Débit 21x/22x/23x/24x (hors 28/29) -> Fiche Immobilisation (FixedAsset)
 *  5. Débit 4441x + Crédit 5x          -> Déclaration TVA marquée PAYEE si correspondance exacte
 *  6. Débit 421x/467x + Crédit 5x      -> Note de frais approuvée marquée PAID si correspondance exacte
 *
 * Garanties :
 *  - Jamais de ré-émission vers IntegrationEventBus (zéro boucle infinie).
 *  - Idempotence stricte via référence `COMPTA-<numEcriture>` / `IMMO-<numEcriture>`.
 *  - Non bloquant pour la validation légale OHADA (isolation try/catch par module).
 */
@Injectable()
export class ComptaReverseSyncService {
  private readonly logger = new Logger(ComptaReverseSyncService.name);
  private readonly syncedTenants = new Set<string>();
  private readonly inFlightSyncs = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Garantit une resynchronisation rétroactive unique (1 fois par tenant au démarrage,
   * dédupliquée entre tous les modules appelants : Encaissements, Achats, Immobilisations, Clients).
   */
  async ensureTenantSynced(tenantId: string, userId = 'SYSTEM_AUTO_SYNC'): Promise<void> {
    if (!tenantId || this.syncedTenants.has(tenantId)) return;
    const existing = this.inFlightSyncs.get(tenantId);
    if (existing) {
      await existing;
      return;
    }
    const promise = this.resyncAllValidatedEcritures(tenantId, userId)
      .then(() => {
        this.syncedTenants.add(tenantId);
      })
      .catch((err) => {
        this.logger.warn(`[ReverseSync][AutoBackfill] ${err?.message || err}`);
      })
      .finally(() => {
        this.inFlightSyncs.delete(tenantId);
      });
    this.inFlightSyncs.set(tenantId, promise);
    await promise;
  }

  async syncValidatedEcriture(
    tenantId: string,
    ecriture: any,
    userId: string,
  ): Promise<ReverseSyncSummary> {
    const syncedModules: ReverseSyncSummary['syncedModules'] = [];

    if (!ecriture || ecriture.statut !== 'VALIDEE') {
      return { skipped: true, reason: 'NOT_VALIDATED', syncedModules };
    }

    // 1. Protection anti-boucle : ignorer les écritures générées automatiquement par les modules
    if (ecriture.evenementSourceId) {
      return { skipped: true, reason: 'HAS_EVENT_SOURCE', syncedModules };
    }
    if (NON_SYNC_ORIGINS.has(String(ecriture.origine || ''))) {
      return { skipped: true, reason: `ORIGIN_${ecriture.origine}`, syncedModules };
    }
    const refUpper = String(ecriture.refPiece || '').trim().toUpperCase();
    // 1b. Cas spécial Contre-passation / Extourne (`EXT-<numOrigine>`) :
    // annule l'encaissement synchronisé correspondant pour préserver la cohérence
    if (refUpper.startsWith('EXT-')) {
      const origNum = String(ecriture.refPiece || '').trim().slice(4).trim();
      if (origNum) {
        try {
          const cancelled = await this.reverseSyncedClientPayment(
            tenantId,
            origNum,
            ecriture.numEcriture || ecriture.id.slice(0, 8),
          );
          if (cancelled) syncedModules.push(cancelled);
        } catch (err: any) {
          this.logger.warn(`[ReverseSync][Extourne] ${err.message}`);
        }
      }
      if (syncedModules.length > 0) {
        await this.auditService
          .tracer(tenantId, 'REVERSE_SYNC', 'REVERSE_SYNC_EXTOURNE', userId || 'SYSTEM', {
            entiteType: 'ComptaEcriture',
            entiteId: ecriture.id,
            detailsJson: { refPiece: ecriture.refPiece, syncedModules },
          })
          .catch(() => {});
      }
      return { skipped: false, reason: 'EXTOURNE_HANDLED', syncedModules };
    }

    if (AUTO_REF_PREFIXES.some((prefix) => refUpper.startsWith(prefix))) {
      return { skipped: true, reason: `AUTO_REF_${refUpper}`, syncedModules };
    }
    if (ecriture.saisiPar === tenantId && ecriture.creePar === tenantId) {
      return { skipped: true, reason: 'SYSTEM_GENERATED_ENTRY', syncedModules };
    }

    const lignes: any[] = Array.isArray(ecriture.lignes) ? ecriture.lignes : [];
    if (lignes.length < 2) {
      return { skipped: true, reason: 'INSUFFICIENT_LINES', syncedModules };
    }

    const numRef = ecriture.numEcriture || ecriture.id.slice(0, 8);
    const syncReference = `COMPTA-${numRef}`;
    const entryDate = ecriture.dateEcriture ? new Date(ecriture.dateEcriture) : new Date();

    const debitTresoLines = lignes.filter(
      (l) => this.isTreasuryAccount(l.compte?.numeroCompte) && Number(l.montantDebit || 0) > 0,
    );
    const creditTresoLines = lignes.filter(
      (l) => this.isTreasuryAccount(l.compte?.numeroCompte) && Number(l.montantCredit || 0) > 0,
    );
    const creditClientLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['411']) && Number(l.montantCredit || 0) > 0,
    );
    const debitSupplierLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['401']) && Number(l.montantDebit || 0) > 0,
    );
    const creditSupplierLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['401']) && Number(l.montantCredit || 0) > 0,
    );
    const debitPurchaseExpenseLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['60', '61', '62', '63']) && Number(l.montantDebit || 0) > 0,
    );
    const debitClientLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['411']) && Number(l.montantDebit || 0) > 0,
    );
    const creditSalesLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['70', '71', '75']) && Number(l.montantCredit || 0) > 0,
    );
    const debitAssetLines = lignes.filter(
      (l) => this.isFixedAssetAcquisitionAccount(l.compte?.numeroCompte) && Number(l.montantDebit || 0) > 0,
    );
    const debitDepreciationLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['681']) && Number(l.montantDebit || 0) > 0,
    );
    const creditDepreciationLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['28']) && Number(l.montantCredit || 0) > 0,
    );
    const debitTvaDueLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['4441', '444']) && Number(l.montantDebit || 0) > 0,
    );
    const debitExpenseReimbLines = lignes.filter(
      (l) => this.startsWithAny(l.compte?.numeroCompte, ['421', '467']) && Number(l.montantDebit || 0) > 0,
    );

    // A. Comptabilité -> Encaissements (Payment + Imputation factures clients)
    if (debitTresoLines.length > 0 && creditClientLines.length > 0) {
      try {
        const res = await this.syncClientPayment(
          tenantId,
          ecriture,
          syncReference,
          entryDate,
          debitTresoLines,
          creditClientLines,
          userId,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Payments] ${err.message}`);
      }
    }

    // A2. Comptabilité -> Clients (auto-création fiche Client sur vente manuelle 411x / 70x)
    if (debitClientLines.length > 0 && creditSalesLines.length > 0) {
      try {
        const res = await this.ensureClientFromAccountLine(tenantId, debitClientLines[0], userId);
        if (res?.created) {
          syncedModules.push({
            module: 'CLIENTS',
            action: 'CLIENT_CREATED',
            entityId: res.id,
          });
        }
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Clients] ${err.message}`);
      }
    }

    // B0. Comptabilité -> Achats / Facture Fournisseur (60x-63x Débit + 401x Crédit)
    if (debitPurchaseExpenseLines.length > 0 && creditSupplierLines.length > 0) {
      try {
        const res = await this.syncSupplierPurchaseInvoice(
          tenantId,
          ecriture,
          syncReference,
          entryDate,
          debitPurchaseExpenseLines,
          creditSupplierLines,
          lignes,
          userId,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][AchatsFacture] ${err.message}`);
      }
    }

    // B. Comptabilité -> Achats / Décaissements Fournisseurs (PurchasePayment)
    if (debitSupplierLines.length > 0 && creditTresoLines.length > 0) {
      try {
        const res = await this.syncSupplierPayment(
          tenantId,
          ecriture,
          syncReference,
          entryDate,
          debitSupplierLines,
          creditTresoLines,
          userId,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Achats] ${err.message}`);
      }
    }

    // C. Comptabilité -> Journal de Caisse / Mobile Money ouvert
    const cashLines = lignes.filter((l) =>
      this.startsWithAny(l.compte?.numeroCompte, ['57', '53']),
    );
    if (cashLines.length > 0) {
      try {
        const res = await this.syncOpenCashSession(
          tenantId,
          ecriture,
          syncReference,
          cashLines,
          userId,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Caisse] ${err.message}`);
      }
    }

    // D. Comptabilité -> Immobilisations (Classe 21-24 hors 28/29)
    if (debitAssetLines.length > 0) {
      try {
        const resList = await this.syncFixedAssets(
          tenantId,
          ecriture,
          numRef,
          entryDate,
          debitAssetLines,
          userId,
        );
        syncedModules.push(...resList);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Immobilisations] ${err.message}`);
      }
    }

    // D2. Comptabilité -> Amortissements Immobilisations (681x Débit / 28x Crédit)
    if (debitDepreciationLines.length > 0 && creditDepreciationLines.length > 0) {
      try {
        const res = await this.syncManualDepreciation(
          tenantId,
          ecriture,
          entryDate,
          creditDepreciationLines,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Amortissements] ${err.message}`);
      }
    }

    // E. Comptabilité -> Fiscalité TVA (règlement 4441 / 5x)
    if (debitTvaDueLines.length > 0 && creditTresoLines.length > 0) {
      try {
        const res = await this.syncTvaSettlement(tenantId, debitTvaDueLines);
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][Fiscalite] ${err.message}`);
      }
    }

    // F. Comptabilité -> Notes de frais (remboursement 421/467 / 5x)
    if (debitExpenseReimbLines.length > 0 && creditTresoLines.length > 0) {
      try {
        const res = await this.syncExpenseReportSettlement(
          tenantId,
          ecriture,
          debitExpenseReimbLines,
        );
        if (res) syncedModules.push(res);
      } catch (err: any) {
        this.logger.warn(`[ReverseSync][NotesFrais] ${err.message}`);
      }
    }

    if (syncedModules.length > 0) {
      await this.auditService
        .tracer(tenantId, 'REVERSE_SYNC', 'REVERSE_SYNC_MODULES', userId || 'SYSTEM', {
          entiteType: 'ComptaEcriture',
          entiteId: ecriture.id,
          detailsJson: { numEcriture: numRef, syncedModules },
        })
        .catch(() => {});
    }

    return { skipped: false, syncedModules };
  }

  private isTreasuryAccount(num?: string | null): boolean {
    return this.startsWithAny(num, ['52', '53', '57']);
  }

  private isFixedAssetAcquisitionAccount(num?: string | null): boolean {
    const s = String(num || '').trim();
    if (!s || s.startsWith('28') || s.startsWith('29')) return false;
    return this.startsWithAny(s, ['21', '22', '23', '24']);
  }

  private startsWithAny(num: string | null | undefined, prefixes: string[]): boolean {
    const s = String(num || '').trim();
    return prefixes.some((p) => s.startsWith(p));
  }

  private inferPaymentMethod(tresoAccount?: string | null): PaymentMethod {
    const s = String(tresoAccount || '').trim();
    if (s.startsWith('57')) return PaymentMethod.cash;
    if (s.startsWith('52')) return PaymentMethod.wire;
    return PaymentMethod.other;
  }

  private async syncClientPayment(
    tenantId: string,
    ecriture: any,
    syncReference: string,
    entryDate: Date,
    debitTresoLines: any[],
    creditClientLines: any[],
    userId: string,
  ) {
    // Idempotence
    const existing = await this.prisma.payment.findFirst({
      where: { tenantId, reference: syncReference, isCancelled: false },
      select: { id: true },
    });
    if (existing) return null;

    const totalAmount = roundDownCent(
      creditClientLines.reduce((s, l) => s + Number(l.montantCredit || 0), 0),
    );
    if (totalAmount <= 0) return null;

    // 1. Résoudre le client via compte auxiliaire, référence facture ou libellé
    let clientId: string | null = null;
    let matchedInvoiceId: string | null = null;

    const auxLine = creditClientLines.find((l) => l.compteAuxiliaire);
    if (auxLine?.compteAuxiliaire?.tiersReferenceExterne) {
      const c = await this.prisma.client.findFirst({
        where: {
          id: auxLine.compteAuxiliaire.tiersReferenceExterne,
          tenantId,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (c) clientId = c.id;
    }

    if (!clientId && auxLine?.compteAuxiliaire?.libelle) {
      const c = await this.prisma.client.findFirst({
        where: {
          tenantId,
          deletedAt: null,
          companyName: { contains: auxLine.compteAuxiliaire.libelle, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (c) clientId = c.id;
    }

    // Recherche d'une facture ouverte mentionnée dans refPiece ou libelle
    const searchTokens = [ecriture.refPiece, ecriture.libelle]
      .filter(Boolean)
      .map((v) => String(v).trim())
      .filter((v) => v.length >= 4);

    if (searchTokens.length > 0) {
      const openInvoices = await this.prisma.invoice.findMany({
        where: {
          tenantId,
          ...(clientId ? { clientId } : {}),
          invoiceType: { not: InvoiceType.PROFORMA },
          status: {
            in: [
              InvoiceStatus.ISSUED,
              InvoiceStatus.SENT,
              InvoiceStatus.PARTIAL,
              InvoiceStatus.OVERDUE,
            ],
          },
          amountDue: { gt: 0.01 },
        },
        select: { id: true, number: true, clientId: true, amountDue: true },
        orderBy: [{ dueDate: 'asc' }, { issueDate: 'asc' }],
        take: 100,
      });

      const haystack = searchTokens.join(' ').toUpperCase();
      const matched = openInvoices.find(
        (inv) => inv.number && haystack.includes(inv.number.toUpperCase()),
      );
      if (matched) {
        matchedInvoiceId = matched.id;
        clientId = clientId || matched.clientId;
      }
    }

    // Repli 1 : correspondance via le libellé du sous-compte 411x (ex. "CLIENT BIO TOBERT" -> "BIO TOBERT")
    const firstClientAcc = creditClientLines[0]?.compte;
    const rawAccountLabel = String(firstClientAcc?.libelle || '')
      .replace(/^(CLIENT|CLIENTS|CLT)\s*[-:–]?\s*/i, '')
      .trim();
    const accNumber = String(firstClientAcc?.numeroCompte || '4111').trim();

    if (!clientId && rawAccountLabel.length >= 2) {
      const byAccName = await this.prisma.client
        .findFirst({
          where: {
            tenantId,
            deletedAt: null,
            companyName: { contains: rawAccountLabel, mode: 'insensitive' },
          },
          select: { id: true },
        })
        .catch(() => null);
      if (byAccName) clientId = byAccName.id;
    }

    // Repli 2 : correspondance unique par nom de client présent dans le libellé
    if (!clientId && ecriture.libelle) {
      const libUpper = String(ecriture.libelle).toUpperCase();
      const clients: Array<{ id: string; companyName: string }> = await this.prisma.client
        .findMany({
          where: { tenantId, deletedAt: null },
          select: { id: true, companyName: true },
          take: 200,
        })
        .catch(() => [] as Array<{ id: string; companyName: string }>);
      const matches = (clients || []).filter(
        (c) =>
          c.companyName &&
          c.companyName.trim().length >= 4 &&
          libUpper.includes(c.companyName.trim().toUpperCase()),
      );
      if (matches.length === 1) {
        clientId = matches[0].id;
      }
    }

    // Repli 3 : création automatique de la fiche Client depuis le compte 411x (garantit la synchro Encaissements même si le dossier n'a pas encore de clients commerciaux)
    if (!clientId) {
      const autoCode = `CLI-${accNumber.replace(/[^A-Z0-9]/gi, '').toUpperCase() || '411'}`.slice(0, 30);
      const existingByCode = await this.prisma.client
        .findFirst({
          where: { tenantId, code: autoCode, deletedAt: null },
          select: { id: true },
        })
        .catch(() => null);
      if (existingByCode) {
        clientId = existingByCode.id;
      } else {
        const companyName =
          auxLine?.compteAuxiliaire?.libelle?.trim() ||
          rawAccountLabel ||
          `Client ${accNumber}`;
        const autoClient = await this.prisma.client
          .create({
            data: {
              tenantId,
              code: autoCode,
              clientType: ClientType.company,
              companyName: companyName.slice(0, 180),
              billingAddress: { street: '', city: '', country: 'BJ' },
              defaultCurrency: 'XOF',
              notes: `Créé automatiquement depuis le compte comptable ${accNumber}`,
              createdBy: userId || 'SYSTEM',
            },
            select: { id: true },
          })
          .catch(() => null);
        if (autoClient) clientId = autoClient.id;
      }
    }

    if (!clientId) return null;

    // 2. Récupérer les factures ouvertes du client (facture ciblée en priorité, puis FIFO)
    const openInvoices = await this.prisma.invoice.findMany({
      where: {
        tenantId,
        clientId,
        invoiceType: { not: InvoiceType.PROFORMA },
        status: {
          in: [
            InvoiceStatus.ISSUED,
            InvoiceStatus.SENT,
            InvoiceStatus.PARTIAL,
            InvoiceStatus.OVERDUE,
          ],
        },
        amountDue: { gt: 0.01 },
      },
      orderBy: [{ dueDate: 'asc' }, { issueDate: 'asc' }],
    });

    const orderedInvoices = matchedInvoiceId
      ? [
          ...openInvoices.filter((i) => i.id === matchedInvoiceId),
          ...openInvoices.filter((i) => i.id !== matchedInvoiceId),
        ]
      : openInvoices;

    let remaining = totalAmount;
    const allocations: Array<{ invoice: any; amount: number }> = [];
    for (const inv of orderedInvoices) {
      if (remaining <= 0.01) break;
      const toApply = roundDownCent(Math.min(remaining, Number(inv.amountDue || 0)));
      if (toApply > 0) {
        allocations.push({ invoice: inv, amount: toApply });
        remaining = roundDownCent(remaining - toApply);
      }
    }

    const paymentMethod = this.inferPaymentMethod(debitTresoLines[0]?.compte?.numeroCompte);

    const created = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.create({
        data: {
          tenantId,
          clientId: clientId!,
          reference: syncReference,
          paymentDate: entryDate,
          amount: totalAmount,
          currency: 'XOF',
          exchangeRate: 1,
          paymentMethod,
          unallocatedAmount: Math.max(0, remaining),
          notes: `Synchronisé automatiquement depuis la comptabilité (${ecriture.numEcriture || syncReference}) — ${ecriture.libelle}`,
          createdBy: userId || 'SYSTEM',
        },
      });

      for (const alloc of allocations) {
        await tx.paymentImputation.create({
          data: {
            tenantId,
            paymentId: payment.id,
            invoiceId: alloc.invoice.id,
            amount: alloc.amount,
          },
        });

        const newPaid = roundDownCent(Number(alloc.invoice.amountPaid || 0) + alloc.amount);
        const newDue = Math.max(0, roundDownCent(Number(alloc.invoice.totalTtc || 0) - newPaid));
        const newStatus = newDue <= 0.01 ? InvoiceStatus.PAID : InvoiceStatus.PARTIAL;

        await tx.invoice.update({
          where: { id: alloc.invoice.id },
          data: {
            amountPaid: newPaid,
            amountDue: newDue,
            status: newStatus,
          },
        });
      }

      return payment;
    });

    return {
      module: 'ENCAISSEMENTS',
      action: 'PAYMENT_CREATED',
      entityId: created.id,
      amount: totalAmount,
    };
  }

  private async syncSupplierPayment(
    tenantId: string,
    ecriture: any,
    syncReference: string,
    entryDate: Date,
    debitSupplierLines: any[],
    creditTresoLines: any[],
    userId: string,
  ) {
    const existing = await (this.prisma as any).purchasePayment?.findFirst({
      where: { tenantId, reference: syncReference },
      select: { id: true },
    });
    if (existing) return null;

    const totalAmount = roundDownCent(
      debitSupplierLines.reduce((s, l) => s + Number(l.montantDebit || 0), 0),
    );
    if (totalAmount <= 0) return null;

    const auxLine = debitSupplierLines.find((l) => l.compteAuxiliaire);
    let supplierId: string | null = null;
    if (auxLine?.compteAuxiliaire?.tiersReferenceExterne) {
      const sup = await (this.prisma as any).supplier?.findFirst({
        where: { id: auxLine.compteAuxiliaire.tiersReferenceExterne, tenantId },
        select: { id: true },
      });
      if (sup) supplierId = sup.id;
    }

    if (!supplierId) {
      const firstSupAcc = debitSupplierLines[0]?.compte;
      const supAccNum = String(firstSupAcc?.numeroCompte || '').trim();
      const rawSupName = String(firstSupAcc?.libelle || '')
        .replace(/^(FOURNISSEUR|FOURNISSEURS|FRS|FRN)\s*[-:–]?\s*/i, '')
        .trim();
      const autoSupCode = `FRS-${supAccNum.replace(/[^A-Z0-9]/gi, '').toUpperCase() || '401'}`.slice(0, 30);

      const byCode = await (this.prisma as any).supplier
        ?.findFirst({ where: { tenantId, code: autoSupCode }, select: { id: true } })
        .catch(() => null);
      if (byCode) {
        supplierId = byCode.id;
      } else if (rawSupName.length >= 2) {
        const byName = await (this.prisma as any).supplier
          ?.findFirst({
            where: { tenantId, name: { contains: rawSupName, mode: 'insensitive' } },
            select: { id: true },
          })
          .catch(() => null);
        if (byName) supplierId = byName.id;
      }
    }

    const openPurchases = await (this.prisma as any).purchaseInvoice?.findMany({
      where: {
        tenantId,
        ...(supplierId ? { supplierId } : {}),
        status: { in: ['VALIDATED', 'PARTIALLY_PAID'] },
      },
      orderBy: [{ dueDate: 'asc' }, { issueDate: 'asc' }],
      take: 100,
    });
    if (!Array.isArray(openPurchases) || openPurchases.length === 0) return null;

    const haystack = `${ecriture.refPiece || ''} ${ecriture.libelle || ''}`.toUpperCase();
    let target = openPurchases.find(
      (p: any) =>
        (p.internalNumber && haystack.includes(String(p.internalNumber).toUpperCase())) ||
        (p.supplierInvoiceRef && haystack.includes(String(p.supplierInvoiceRef).toUpperCase())),
    );
    if (!target && supplierId) {
      target = openPurchases[0];
    }
    if (!target) return null;

    const remainingBefore = Math.max(
      0,
      roundDownCent(Number(target.netAPayer || 0) - Number(target.amountPaid || 0)),
    );
    if (remainingBefore <= 0.01) return null;

    const applied = roundDownCent(Math.min(totalAmount, remainingBefore));
    const tresoAcc = String(creditTresoLines[0]?.compte?.numeroCompte || '');
    const method = tresoAcc.startsWith('57')
      ? 'ESPECES'
      : tresoAcc.startsWith('53')
      ? 'MOBILE_MONEY'
      : 'VIREMENT';

    const created = await this.prisma.$transaction(async (tx: any) => {
      const pay = await tx.purchasePayment.create({
        data: {
          tenantId,
          purchaseInvoiceId: target.id,
          paymentDate: entryDate,
          amount: applied,
          method,
          reference: syncReference,
          notes: `Synchronisé depuis la comptabilité (${ecriture.numEcriture || syncReference})`,
          createdBy: userId || 'SYSTEM',
        },
      });
      const newPaid = roundDownCent(Number(target.amountPaid || 0) + applied);
      const newStatus =
        newPaid >= Number(target.netAPayer || 0) - 0.01 ? 'PAID' : 'PARTIALLY_PAID';
      await tx.purchaseInvoice.update({
        where: { id: target.id },
        data: { amountPaid: newPaid, status: newStatus },
      });
      return pay;
    });

    return {
      module: 'ACHATS',
      action: 'PURCHASE_PAYMENT_CREATED',
      entityId: created.id,
      amount: applied,
    };
  }

  private async syncOpenCashSession(
    tenantId: string,
    ecriture: any,
    syncReference: string,
    cashLines: any[],
    userId: string,
  ) {
    const existing = await (this.prisma as any).cashRegisterMovement?.findFirst({
      where: { tenantId, reference: syncReference },
      select: { id: true },
    });
    if (existing) return null;

    const firstNum = String(cashLines[0]?.compte?.numeroCompte || '');
    const expectedType = firstNum.startsWith('53') ? 'MOBILE_MONEY' : 'CAISSE';

    const session = await (this.prisma as any).cashRegisterSession?.findFirst({
      where: { tenantId, statut: 'OUVERTE', typeCompte: expectedType },
      orderBy: { dateSession: 'desc' },
    });
    if (!session) return null;

    let addedEntrees = 0;
    let addedSorties = 0;
    for (const l of cashLines) {
      const debit = roundDownCent(Number(l.montantDebit || 0));
      const credit = roundDownCent(Number(l.montantCredit || 0));
      if (debit > 0) {
        await (this.prisma as any).cashRegisterMovement.create({
          data: {
            sessionId: session.id,
            tenantId,
            sens: 'ENTREE',
            montant: debit,
            libelle: `[Compta ${ecriture.numEcriture || ''}] ${l.libelleLigne || ecriture.libelle}`.trim(),
            reference: syncReference,
            mode: expectedType === 'MOBILE_MONEY' ? 'MOBILE_MONEY' : 'ESPECES',
            createdBy: userId || 'SYSTEM',
          },
        });
        addedEntrees += debit;
      }
      if (credit > 0) {
        await (this.prisma as any).cashRegisterMovement.create({
          data: {
            sessionId: session.id,
            tenantId,
            sens: 'SORTIE',
            montant: credit,
            libelle: `[Compta ${ecriture.numEcriture || ''}] ${l.libelleLigne || ecriture.libelle}`.trim(),
            reference: syncReference,
            mode: expectedType === 'MOBILE_MONEY' ? 'MOBILE_MONEY' : 'ESPECES',
            createdBy: userId || 'SYSTEM',
          },
        });
        addedSorties += credit;
      }
    }

    if (addedEntrees <= 0 && addedSorties <= 0) return null;

    const totalEntrees = roundDownCent(Number(session.totalEntrees || 0) + addedEntrees);
    const totalSorties = roundDownCent(Number(session.totalSorties || 0) + addedSorties);
    const soldeTheorique = roundDownCent(
      Number(session.soldeOuverture || 0) + totalEntrees - totalSorties,
    );

    await (this.prisma as any).cashRegisterSession.update({
      where: { id: session.id },
      data: { totalEntrees, totalSorties, soldeTheorique },
    });

    return {
      module: 'TRESORERIE_CAISSE',
      action: 'CASH_MOVEMENT_SYNCED',
      entityId: session.id,
      amount: roundDownCent(addedEntrees - addedSorties),
    };
  }

  private async syncFixedAssets(
    tenantId: string,
    ecriture: any,
    numRef: string,
    entryDate: Date,
    debitAssetLines: any[],
    userId: string,
  ) {
    const results: ReverseSyncSummary['syncedModules'] = [];

    for (let i = 0; i < debitAssetLines.length; i++) {
      const l = debitAssetLines[i];
      const montant = roundDownCent(Number(l.montantDebit || 0));
      if (montant <= 0) continue;

      const code = `IMMO-${numRef}${debitAssetLines.length > 1 ? `-${i + 1}` : ''}`.slice(0, 40);
      const exists = await (this.prisma as any).fixedAsset?.findFirst({
        where: { tenantId, code },
        select: { id: true },
      });
      if (exists) continue;

      const accNum = String(l.compte?.numeroCompte || '244200');
      const category = accNum.startsWith('21')
        ? 'INCORPORELLE'
        : accNum.startsWith('22')
        ? 'TERRAIN'
        : accNum.startsWith('23')
        ? 'CONSTRUCTION'
        : accNum.startsWith('245')
        ? 'MATERIEL_TRANSPORT'
        : 'MATERIEL_BUREAU_INFO';
      const depreciationAccount = accNum.length >= 4 ? `28${accNum.slice(1, 5)}`.padEnd(6, '0') : '284400';

      const created = await (this.prisma as any).fixedAsset?.create({
        data: {
          tenantId,
          code,
          name: (l.libelleLigne || ecriture.libelle || `Immobilisation ${accNum}`).slice(0, 180),
          category,
          acquisitionDate: entryDate,
          serviceDate: entryDate,
          acquisitionValue: montant,
          residualValue: 0,
          usefulLifeYears: category === 'CONSTRUCTION' ? 20 : category === 'TERRAIN' ? 1 : 5,
          depreciationMethod: 'LINEAIRE',
          assetAccount: accNum,
          depreciationAccount,
          expenseAccount: accNum.startsWith('21') ? '681200' : '681300',
          status: 'ACTIVE',
          notes: `Créée automatiquement depuis l'écriture comptable ${numRef}`,
          createdBy: userId || 'SYSTEM',
        },
      });

      if (created) {
        results.push({
          module: 'IMMOBILISATIONS',
          action: 'FIXED_ASSET_CREATED',
          entityId: created.id,
          amount: montant,
        });
      }
    }

    return results;
  }

  private async syncTvaSettlement(tenantId: string, debitTvaDueLines: any[]) {
    const amount = roundDownCent(
      debitTvaDueLines.reduce((s, l) => s + Number(l.montantDebit || 0), 0),
    );
    if (amount <= 0) return null;

    const pending = await (this.prisma as any).fiscalTvaDeclaration
      ?.findMany({
        where: { tenantId, statut: { in: ['LIQUIDEE', 'DECLAREE', 'VALIDEE'] } },
        orderBy: { createdAt: 'asc' },
        take: 10,
      })
      .catch(() => []);

    const match = (pending || []).find(
      (d: any) => Math.abs(Number(d.tvaAPayer || d.soldeAPayer || 0) - amount) <= 1,
    );
    if (!match) return null;

    await (this.prisma as any).fiscalTvaDeclaration.update({
      where: { id: match.id },
      data: { statut: 'PAYEE' },
    });

    return {
      module: 'FISCALITE_TVA',
      action: 'TVA_MARKED_PAID',
      entityId: match.id,
      amount,
    };
  }

  private async syncExpenseReportSettlement(
    tenantId: string,
    ecriture: any,
    debitLines: any[],
  ) {
    const amount = roundDownCent(
      debitLines.reduce((s, l) => s + Number(l.montantDebit || 0), 0),
    );
    if (amount <= 0) return null;

    const pending = await (this.prisma as any).expenseReport
      ?.findMany({
        where: { tenantId, status: { in: ['APPROVED', 'VALIDATED'] } },
        orderBy: { updatedAt: 'asc' },
        take: 20,
      })
      .catch(() => []);

    const haystack = `${ecriture.refPiece || ''} ${ecriture.libelle || ''}`.toUpperCase();
    const match = (pending || []).find((r: any) => {
      const m = Number(r.totalAmount || r.montantTotal || 0);
      const exactAmount = Math.abs(m - amount) <= 1;
      const refMatch = r.reference && haystack.includes(String(r.reference).toUpperCase());
      return refMatch || exactAmount;
    });
    if (!match) return null;

    await (this.prisma as any).expenseReport.update({
      where: { id: match.id },
      data: { status: 'PAID' },
    });

    return {
      module: 'NOTES_FRAIS',
      action: 'EXPENSE_REPORT_MARKED_PAID',
      entityId: match.id,
      amount,
    };
  }

  private async reverseSyncedClientPayment(
    tenantId: string,
    origNum: string,
    extourneNum: string,
  ) {
    const syncRef = `COMPTA-${origNum}`;
    const payment = await this.prisma.payment.findFirst({
      where: { tenantId, reference: syncRef, isCancelled: false },
      include: { imputations: { include: { invoice: true } } },
    });
    if (!payment) return null;

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          isCancelled: true,
          cancelledAt: new Date(),
          cancelReason: `Contre-passation comptable (${extourneNum})`,
        },
      });

      for (const imp of payment.imputations || []) {
        const inv = imp.invoice;
        if (!inv) continue;
        const newPaid = Math.max(0, roundDownCent(Number(inv.amountPaid || 0) - Number(imp.amount || 0)));
        const newDue = Math.max(0, roundDownCent(Number(inv.totalTtc || 0) - newPaid));
        const newStatus =
          newPaid <= 0.01
            ? InvoiceStatus.SENT
            : newDue <= 0.01
            ? InvoiceStatus.PAID
            : InvoiceStatus.PARTIAL;
        await tx.invoice.update({
          where: { id: inv.id },
          data: { amountPaid: newPaid, amountDue: newDue, status: newStatus },
        });
      }
    });

    return {
      module: 'ENCAISSEMENTS',
      action: 'PAYMENT_CANCELLED_BY_EXTOURNE',
      entityId: payment.id,
      amount: payment.amount,
    };
  }

  private async syncManualDepreciation(
    tenantId: string,
    ecriture: any,
    entryDate: Date,
    creditDepreciationLines: any[],
  ) {
    const fiscalYear = entryDate.getFullYear();
    const totalAmount = roundDownCent(
      creditDepreciationLines.reduce((s, l) => s + Number(l.montantCredit || 0), 0),
    );
    if (totalAmount <= 0) return null;

    const plannedRows = await (this.prisma as any).fixedAssetDepreciation
      ?.findMany({
        where: {
          fiscalYear,
          status: 'PLANNED',
          asset: { tenantId, status: 'ACTIVE' },
        },
        include: { asset: { select: { id: true, code: true, name: true, depreciationAccount: true } } },
        take: 100,
      })
      .catch(() => []);

    const haystack = `${ecriture.refPiece || ''} ${ecriture.libelle || ''}`.toUpperCase();
    const match = (plannedRows || []).find((row: any) => {
      const amtMatch = Math.abs(Number(row.annualAmount || 0) - totalAmount) <= 1;
      const codeMatch = row.asset?.code && haystack.includes(String(row.asset.code).toUpperCase());
      return codeMatch || amtMatch;
    });
    if (!match) return null;

    await (this.prisma as any).fixedAssetDepreciation.update({
      where: { id: match.id },
      data: {
        status: 'POSTED',
        accountingEntryId: ecriture.id,
        postedAt: entryDate,
      },
    });

    return {
      module: 'IMMOBILISATIONS',
      action: 'DEPRECIATION_MARKED_POSTED',
      entityId: match.id,
      amount: totalAmount,
    };
  }

  private async ensureClientFromAccountLine(
    tenantId: string,
    clientLine: any,
    userId: string,
  ): Promise<{ id: string; created: boolean } | null> {
    const acc = clientLine?.compte;
    const accNumber = String(acc?.numeroCompte || '4111').trim();
    const rawLabel = String(acc?.libelle || '')
      .replace(/^(CLIENT|CLIENTS|CLT)\s*[-:–]?\s*/i, '')
      .trim();
    const autoCode = `CLI-${accNumber.replace(/[^A-Z0-9]/gi, '').toUpperCase() || '411'}`.slice(0, 30);

    const existing = await this.prisma.client
      .findFirst({
        where: {
          tenantId,
          deletedAt: null,
          OR: [
            { code: autoCode },
            ...(rawLabel.length >= 2
              ? [{ companyName: { contains: rawLabel, mode: 'insensitive' as const } }]
              : []),
          ],
        },
        select: { id: true },
      })
      .catch(() => null);
    if (existing) return { id: existing.id, created: false };

    const created = await this.prisma.client
      .create({
        data: {
          tenantId,
          code: autoCode,
          clientType: ClientType.company,
          companyName: (rawLabel || `Client ${accNumber}`).slice(0, 180),
          billingAddress: { street: '', city: '', country: 'BJ' },
          defaultCurrency: 'XOF',
          notes: `Créé automatiquement depuis le compte comptable ${accNumber}`,
          createdBy: userId || 'SYSTEM',
        },
        select: { id: true },
      })
      .catch(() => null);
    return created ? { id: created.id, created: true } : null;
  }

  private async syncSupplierPurchaseInvoice(
    tenantId: string,
    ecriture: any,
    syncReference: string,
    entryDate: Date,
    debitPurchaseExpenseLines: any[],
    creditSupplierLines: any[],
    allLignes: any[],
    userId: string,
  ) {
    // Idempotence : vérifier si déjà synchronisée ou créée par le module Achats
    const existing = await (this.prisma as any).purchaseInvoice
      ?.findFirst({
        where: {
          tenantId,
          OR: [{ internalNumber: syncReference }, { accountingEntryId: ecriture.id }],
        },
        select: { id: true },
      })
      .catch(() => null);
    if (existing) return null;

    const totalTtc = roundDownCent(
      creditSupplierLines.reduce((s, l) => s + Number(l.montantCredit || 0), 0),
    );
    if (totalTtc <= 0) return null;

    const totalHt = roundDownCent(
      debitPurchaseExpenseLines.reduce((s, l) => s + Number(l.montantDebit || 0), 0),
    );
    const totalTva = roundDownCent(
      allLignes
        .filter((l) => this.startsWithAny(l.compte?.numeroCompte, ['445']) && Number(l.montantDebit || 0) > 0)
        .reduce((s, l) => s + Number(l.montantDebit || 0), 0),
    );

    // Résoudre ou créer automatiquement le Fournisseur depuis le compte 401x
    const firstSupAcc = creditSupplierLines[0]?.compte;
    const supAccNum = String(firstSupAcc?.numeroCompte || '4011').trim();
    const rawSupName = String(firstSupAcc?.libelle || '')
      .replace(/^(FOURNISSEUR|FOURNISSEURS|FRS|FRN)\s*[-:–]?\s*/i, '')
      .trim();
    const autoSupCode = `FRS-${supAccNum.replace(/[^A-Z0-9]/gi, '').toUpperCase() || '401'}`.slice(0, 30);

    let supplier = await (this.prisma as any).supplier
      ?.findFirst({
        where: {
          tenantId,
          OR: [
            { code: autoSupCode },
            ...(rawSupName.length >= 2
              ? [{ name: { contains: rawSupName, mode: 'insensitive' } }]
              : []),
          ],
        },
        select: { id: true, paymentTermDays: true },
      })
      .catch(() => null);

    if (!supplier) {
      supplier = await (this.prisma as any).supplier
        ?.create({
          data: {
            tenantId,
            code: autoSupCode,
            name: (rawSupName || `Fournisseur ${supAccNum}`).slice(0, 180),
            compteComptable: supAccNum.slice(0, 20),
            category: debitPurchaseExpenseLines[0]?.compte?.numeroCompte?.startsWith('62')
              ? 'SERVICES'
              : 'MARCHANDISES',
            notes: `Créé automatiquement depuis le compte comptable ${supAccNum}`,
          },
          select: { id: true, paymentTermDays: true },
        })
        .catch(() => null);
    }
    if (!supplier) return null;

    const dueDate = new Date(
      entryDate.getTime() + Number(supplier.paymentTermDays ?? 30) * 24 * 3600 * 1000,
    );
    const firstExpAcc = String(debitPurchaseExpenseLines[0]?.compte?.numeroCompte || '601100');
    const nature = firstExpAcc.startsWith('61') || firstExpAcc.startsWith('62') || firstExpAcc.startsWith('63')
      ? 'SERVICES'
      : 'BIENS';

    const created = await (this.prisma as any).purchaseInvoice?.create({
      data: {
        tenantId,
        supplierId: supplier.id,
        internalNumber: syncReference,
        supplierInvoiceRef: String(ecriture.refPiece || ecriture.numEcriture || syncReference).slice(0, 80),
        issueDate: entryDate,
        dueDate,
        nature,
        status: 'VALIDATED',
        currency: 'XOF',
        totalHt: totalHt || totalTtc,
        totalTva,
        tvaDeductible: totalTva > 0,
        aibRate: 0,
        aibAmount: 0,
        totalTtc,
        netAPayer: totalTtc,
        amountPaid: 0,
        accountingEntryId: ecriture.id,
        notes: `Synchronisé automatiquement depuis la comptabilité (${ecriture.numEcriture || syncReference})`,
        createdBy: userId || 'SYSTEM',
        lines: {
          create: debitPurchaseExpenseLines.map((l) => {
            const ht = roundDownCent(Number(l.montantDebit || 0));
            return {
              description: String(l.libelleLigne || ecriture.libelle || 'Achat comptable').slice(0, 240),
              quantity: 1,
              unitPriceHt: ht,
              tvaRate: totalTva > 0 && totalHt > 0 ? Math.round((totalTva / totalHt) * 100) : 0,
              accountNumber: String(l.compte?.numeroCompte || '601100').slice(0, 20),
              totalHt: ht,
              totalTva: 0,
              totalTtc: ht,
            };
          }),
        },
      },
      select: { id: true },
    });

    if (!created) return null;
    return {
      module: 'ACHATS',
      action: 'PURCHASE_INVOICE_CREATED',
      entityId: created.id,
      amount: totalTtc,
    };
  }

  /**
   * Resynchronisation rétroactive & idempotente de toutes les écritures validées
   * d'un tenant (utile pour les écritures validées avant l'activation du moteur inverse).
   */
  async resyncAllValidatedEcritures(tenantId: string, userId: string) {
    const ecritures = await (this.prisma as any).comptaEcriture.findMany({
      where: {
        tenantId,
        statut: 'VALIDEE',
        evenementSourceId: null,
        origine: { in: ['MANUELLE', 'MODELE', 'IMPORT_HISTORIQUE'] },
      },
      include: {
        lignes: { include: { compte: true, compteAuxiliaire: true } },
        journal: true,
      },
      orderBy: [{ dateEcriture: 'asc' }, { creeLe: 'asc' }],
    });

    const synced: Array<{ ecritureId: string; numEcriture: string | null; modules: any[] }> = [];
    for (const e of ecritures || []) {
      const res = await this.syncValidatedEcriture(tenantId, e, userId);
      if (res.syncedModules.length > 0) {
        synced.push({
          ecritureId: e.id,
          numEcriture: e.numEcriture,
          modules: res.syncedModules,
        });
      }
    }
    return {
      scannedCount: (ecritures || []).length,
      syncedCount: synced.length,
      synced,
    };
  }
}
