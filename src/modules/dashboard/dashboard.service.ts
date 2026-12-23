import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { roundDownCent } from '../../shared/utils/invoice-calculator';
import { ISSUED_IMMUTABLE_STATUSES } from '../invoices/enums/invoice-status.enum';
import { InvoiceStatus } from '../invoices/enums/invoice-status.enum';
import { InvoiceType } from '../invoices/enums/invoice-type.enum';
import { QuotationStatus } from '../quotations/enums/quotation-status.enum';
import { DashboardQueryDto } from './dto/dashboard-query.dto';
import {
  computeAgedBalance,
  daysPastDue,
} from './utils/aged-balance.util';
import {
  DatePeriod,
  computeVariationPercent,
  defaultMonthPeriod,
  endOfDay,
  previousYearPeriod,
  startOfDay,
} from './utils/period.util';

const EMITTED_INVOICE_STATUSES = ISSUED_IMMUTABLE_STATUSES;

const SENT_QUOTATION_STATUSES: QuotationStatus[] = [
  QuotationStatus.SENT,
  QuotationStatus.VIEWED,
  QuotationStatus.ACCEPTED,
  QuotationStatus.CONVERTED,
  QuotationStatus.DECLINED,
  QuotationStatus.EXPIRED,
];

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getCommercialDashboard(tenantId: string, query: DashboardQueryDto) {
    const period = this.resolvePeriod(query);
    const previousPeriod = previousYearPeriod(period);

    const issuedInvoiceFilter = this.emittedInvoiceFilter(tenantId, period);

    const [
      periodInvoices,
      previousInvoices,
      overdueAgg,
      quotationStats,
      topClientRows,
      topArticleRows,
      unpaidForAging,
      upcomingDue,
      accountingRows,
      pendingEcrituresCount,
      periodPaymentsAgg,
    ] = await Promise.all([
      this.prisma.invoice.findMany({
        where: issuedInvoiceFilter,
        select: { baseHt: true, invoiceType: true },
      }),
      this.prisma.invoice.findMany({
        where: this.emittedInvoiceFilter(tenantId, previousPeriod),
        select: { baseHt: true, invoiceType: true },
      }),
      this.prisma.invoice.aggregate({
        where: {
          tenantId,
          status: InvoiceStatus.OVERDUE,
          amountDue: { gt: 0.01 },
          invoiceType: { not: InvoiceType.PROFORMA },
        },
        _sum: { amountDue: true },
        _count: true,
      }),
      this.getQuotationConversionStats(tenantId, period),
      this.getTopClients(tenantId, period),
      this.getTopArticles(tenantId, period),
      this.prisma.invoice.findMany({
        where: {
          tenantId,
          amountDue: { gt: 0.01 },
          dueDate: { not: null },
          invoiceType: { not: InvoiceType.PROFORMA },
          status: {
            in: [
              InvoiceStatus.ISSUED,
              InvoiceStatus.SENT,
              InvoiceStatus.PARTIAL,
              InvoiceStatus.OVERDUE,
            ],
          },
        },
        select: { amountDue: true, dueDate: true },
      }),
      this.prisma.invoice.findMany({
        where: {
          tenantId,
          status: { in: [InvoiceStatus.SENT, InvoiceStatus.PARTIAL] },
          amountDue: { gt: 0.01 },
          dueDate: {
            gte: startOfDay(new Date()),
            lte: endOfDay(this.addDays(new Date(), 7)),
          },
          invoiceType: { not: InvoiceType.PROFORMA },
        },
        include: {
          client: { select: { id: true, companyName: true } },
        },
        orderBy: { dueDate: 'asc' },
        take: 50,
      }),
      (this.prisma as any)
        .$queryRaw`
          SELECT
            COALESCE(SUM(CASE
              WHEN e.date_ecriture >= ${period.from} AND e.date_ecriture <= ${period.to}
               AND (c.numero_compte LIKE '70%' OR c.numero_compte LIKE '71%' OR c.numero_compte LIKE '72%' OR c.numero_compte LIKE '75%')
              THEN l.montant_credit - l.montant_debit ELSE 0 END), 0) AS "caComptable",
            COALESCE(SUM(CASE
              WHEN e.date_ecriture >= ${period.from} AND e.date_ecriture <= ${period.to}
               AND c.numero_compte LIKE '7%'
              THEN l.montant_credit - l.montant_debit ELSE 0 END), 0) AS "produitsTotaux",
            COALESCE(SUM(CASE
              WHEN e.date_ecriture >= ${period.from} AND e.date_ecriture <= ${period.to}
               AND c.numero_compte LIKE '6%'
              THEN l.montant_debit - l.montant_credit ELSE 0 END), 0) AS "chargesComptables",
            COALESCE(SUM(CASE
              WHEN e.date_ecriture >= ${period.from} AND e.date_ecriture <= ${period.to}
               AND (c.numero_compte LIKE '52%' OR c.numero_compte LIKE '53%' OR c.numero_compte LIKE '57%')
              THEN l.montant_debit ELSE 0 END), 0) AS "encaissementsComptables",
            COALESCE(SUM(CASE
              WHEN e.date_ecriture >= ${period.from} AND e.date_ecriture <= ${period.to}
               AND (c.numero_compte LIKE '52%' OR c.numero_compte LIKE '53%' OR c.numero_compte LIKE '57%')
              THEN l.montant_credit ELSE 0 END), 0) AS "decaissementsComptables",
            COALESCE(SUM(CASE
              WHEN (c.numero_compte LIKE '52%' OR c.numero_compte LIKE '53%' OR c.numero_compte LIKE '57%')
              THEN l.montant_debit - l.montant_credit ELSE 0 END), 0) AS "tresorerieComptable",
            COALESCE(SUM(CASE
              WHEN c.numero_compte LIKE '411%'
              THEN l.montant_debit - l.montant_credit ELSE 0 END), 0) AS "creancesClients411",
            COALESCE(SUM(CASE
              WHEN c.numero_compte LIKE '401%'
              THEN l.montant_credit - l.montant_debit ELSE 0 END), 0) AS "dettesFournisseurs401"
          FROM compta_ecriture_ligne l
          INNER JOIN compta_ecriture e ON e.id = l.ecriture_id
          INNER JOIN compta_compte c ON c.id = l.compte_id
          WHERE e.tenant_id = ${tenantId}
            AND e.statut = 'VALIDEE'
            AND c.tenant_id = ${tenantId}
        `
        .catch(() => []),
      (this.prisma as any).comptaEcriture
        ?.count({
          where: {
            tenantId,
            statut: { in: ['BROUILLON', 'EN_ATTENTE_VALIDATION'] },
          },
        })
        .catch(() => 0) ?? 0,
      this.prisma.payment
        .aggregate({
          where: {
            tenantId,
            isCancelled: false,
            paymentDate: { gte: period.from, lte: period.to },
          },
          _sum: { amount: true },
          _count: true,
        })
        .catch(() => ({ _sum: { amount: 0 }, _count: 0 })),
    ]);

    const revenueHt = this.sumRevenueHt(periodInvoices);
    const previousRevenueHt = this.sumRevenueHt(previousInvoices);
    const accRow = Array.isArray(accountingRows) && accountingRows[0] ? accountingRows[0] : {};
    const caComptable = roundDownCent(Number(accRow.caComptable || 0));
    const produitsTotaux = roundDownCent(Number(accRow.produitsTotaux || 0));
    const chargesComptables = roundDownCent(Number(accRow.chargesComptables || 0));
    const resultatNetComptable = roundDownCent(produitsTotaux - chargesComptables);
    const encaissementsComptables = roundDownCent(Number(accRow.encaissementsComptables || 0));
    const decaissementsComptables = roundDownCent(Number(accRow.decaissementsComptables || 0));
    const tresorerieComptable = roundDownCent(Number(accRow.tresorerieComptable || 0));
    const creancesClients411 = roundDownCent(Number(accRow.creancesClients411 || 0));
    const dettesFournisseurs401 = roundDownCent(Number(accRow.dettesFournisseurs401 || 0));
    const totalEncaisseCommercial = roundDownCent(Number(periodPaymentsAgg?._sum?.amount || 0));
    const nbPaiementsPeriode = Number(periodPaymentsAgg?._count || 0);

    return {
      period: {
        from: period.from.toISOString().slice(0, 10),
        to: period.to.toISOString().slice(0, 10),
      },
      revenue: {
        revenueHt,
        variationPercent: computeVariationPercent(revenueHt, previousRevenueHt),
        previousPeriodRevenueHt: previousRevenueHt,
      },
      issuedInvoiceCount: periodInvoices.length,
      totalOverdueAmountTtc: roundDownCent(overdueAgg._sum.amountDue ?? 0),
      quotationConversionRate: quotationStats.rate,
      topClients: topClientRows,
      topArticles: topArticleRows,
      agedBalance: computeAgedBalance(unpaidForAging),
      upcomingDueInvoices: upcomingDue.map((inv) => ({
        id: inv.id,
        number: inv.number,
        clientId: inv.clientId,
        clientName: inv.client.companyName,
        dueDate: inv.dueDate!,
        amountDue: inv.amountDue,
        daysUntilDue: inv.dueDate
          ? Math.max(0, -daysPastDue(inv.dueDate, new Date()))
          : 0,
      })),
      accounting: {
        caComptable,
        chargesComptables,
        resultatNetComptable,
        tresorerieComptable,
        encaissementsComptables,
        decaissementsComptables,
        creancesClients411,
        dettesFournisseurs401,
        ecrituresEnAttenteCount: Number(pendingEcrituresCount || 0),
        ecartCaFactureVsCompta: roundDownCent(revenueHt - caComptable),
      },
      encaissements: {
        totalEncaisseCommercial,
        totalEncaisseComptable: encaissementsComptables,
        nbPaiementsPeriode,
      },
    };
  }

  private resolvePeriod(query: DashboardQueryDto): DatePeriod {
    if (!query.from && !query.to) {
      return defaultMonthPeriod();
    }

    if (!query.from || !query.to) {
      throw new BadRequestException('Both from and to are required');
    }

    const from = startOfDay(new Date(query.from));
    const to = endOfDay(new Date(query.to));

    if (from > to) {
      throw new BadRequestException('from must be before to');
    }

    return { from, to };
  }

  private emittedInvoiceFilter(
    tenantId: string,
    period: DatePeriod,
  ): Prisma.InvoiceWhereInput {
    return {
      tenantId,
      status: { in: EMITTED_INVOICE_STATUSES },
      invoiceType: { not: InvoiceType.PROFORMA },
      issueDate: { gte: period.from, lte: period.to },
    };
  }

  private sumRevenueHt(
    invoices: Array<{ baseHt: number; invoiceType: string }>,
  ): number {
    return roundDownCent(
      invoices.reduce((sum, inv) => {
        const signed =
          inv.invoiceType === InvoiceType.CREDIT_NOTE ? -inv.baseHt : inv.baseHt;
        return sum + signed;
      }, 0),
    );
  }

  private async getQuotationConversionStats(
    tenantId: string,
    period: DatePeriod,
  ) {
    const baseWhere: Prisma.QuotationWhereInput = {
      tenantId,
      issueDate: { gte: period.from, lte: period.to },
    };

    const [converted, sentTotal] = await Promise.all([
      this.prisma.quotation.count({
        where: { ...baseWhere, status: QuotationStatus.CONVERTED },
      }),
      this.prisma.quotation.count({
        where: { ...baseWhere, status: { in: SENT_QUOTATION_STATUSES } },
      }),
    ]);

    const rate =
      sentTotal > 0
        ? Math.round((converted / sentTotal) * 10000) / 100
        : null;

    return { converted, sentTotal, rate };
  }

  private async getTopClients(tenantId: string, period: DatePeriod) {
    const invoices = await this.prisma.invoice.findMany({
      where: this.emittedInvoiceFilter(tenantId, period),
      select: {
        clientId: true,
        baseHt: true,
        invoiceType: true,
        client: { select: { companyName: true } },
      },
    });

    const byClient = new Map<
      string,
      { clientName: string; revenueHt: number; invoiceCount: number }
    >();

    for (const inv of invoices) {
      const signed =
        inv.invoiceType === InvoiceType.CREDIT_NOTE ? -inv.baseHt : inv.baseHt;
      const current = byClient.get(inv.clientId) ?? {
        clientName: inv.client.companyName,
        revenueHt: 0,
        invoiceCount: 0,
      };
      current.revenueHt = roundDownCent(current.revenueHt + signed);
      current.invoiceCount += 1;
      byClient.set(inv.clientId, current);
    }

    return Array.from(byClient.entries())
      .map(([clientId, data]) => ({
        clientId,
        clientName: data.clientName,
        revenueHt: data.revenueHt,
        invoiceCount: data.invoiceCount,
      }))
      .sort((a, b) => b.revenueHt - a.revenueHt)
      .slice(0, 5);
  }

  private async getTopArticles(tenantId: string, period: DatePeriod) {
    const lines = await this.prisma.invoiceLine.findMany({
      where: {
        tenantId,
        invoice: this.emittedInvoiceFilter(tenantId, period),
      },
      select: {
        itemId: true,
        description: true,
        lineTotalHt: true,
        quantity: true,
        invoice: { select: { invoiceType: true } },
        item: { select: { name: true } },
      },
    });

    const byArticle = new Map<
      string,
      { itemId: string | null; label: string; revenueHt: number; quantity: number }
    >();

    for (const line of lines) {
      const key = line.itemId ?? line.description;
      const signed =
        line.invoice.invoiceType === InvoiceType.CREDIT_NOTE
          ? -line.lineTotalHt
          : line.lineTotalHt;
      const label = line.item?.name ?? line.description;
      const current = byArticle.get(key) ?? {
        itemId: line.itemId,
        label,
        revenueHt: 0,
        quantity: 0,
      };
      current.revenueHt = roundDownCent(current.revenueHt + signed);
      current.quantity = roundDownCent(current.quantity + line.quantity);
      byArticle.set(key, current);
    }

    return Array.from(byArticle.values())
      .sort((a, b) => b.revenueHt - a.revenueHt)
      .slice(0, 5);
  }

  private addDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  /**
   * Trésorerie & Prévisionnel (V2) :
   * - Solde comptable Classe 5 (Banques 52x / Caisses 57x)
   * - Encaissements & Décaissements réalisés sur 30 jours
   * - Projection Entrées (factures clients) vs Sorties (factures d'achat 401) par horizon (Échu, 0-30j, 31-60j, 61-90j)
   */
  async getTresorerieForecast(tenantId: string) {
    const now = new Date();
    const thirtyDaysAgo = this.addDays(now, -30);
    const in30 = this.addDays(now, 30);
    const in60 = this.addDays(now, 60);
    const in90 = this.addDays(now, 90);

    const [
      classe5Groups,
      recentPaymentsAgg,
      recentPurchasePaymentsAgg,
      unpaidClientInvoices,
      unpaidPurchaseInvoices,
      unpaidTvaDeclarations,
      unpaidExpenseReports,
      unpaidPayrollCycles,
    ] = await Promise.all([
      (this.prisma as any)
        .$queryRaw`
          SELECT c.numero_compte AS "numeroCompte",
                 c.libelle AS "libelle",
                 COALESCE(SUM(l.montant_debit), 0) AS "totalDebit",
                 COALESCE(SUM(l.montant_credit), 0) AS "totalCredit",
                 COALESCE(SUM(CASE
                   WHEN e.date_ecriture >= ${thirtyDaysAgo}
                    AND e.evenement_source_id IS NULL
                    AND e.origine NOT IN ('MOTEUR_REGLES', 'M4', 'M5', 'M7')
                    AND COALESCE(e.ref_piece, '') NOT LIKE 'CAISSE-%'
                    AND COALESCE(e.ref_piece, '') NOT LIKE 'PAY-ACH-%'
                    AND (c.numero_compte LIKE '52%' OR c.numero_compte LIKE '53%' OR c.numero_compte LIKE '57%')
                    AND NOT EXISTS (
                      SELECT 1 FROM payments p
                      WHERE p.tenant_id = ${tenantId}
                        AND p."isCancelled" = false
                        AND p.reference = CONCAT('COMPTA-', COALESCE(e.num_ecriture, LEFT(e.id, 8)))
                    )
                   THEN l.montant_debit ELSE 0 END), 0) AS "entreesDirectes30j",
                 COALESCE(SUM(CASE
                   WHEN e.date_ecriture >= ${thirtyDaysAgo}
                    AND e.evenement_source_id IS NULL
                    AND e.origine NOT IN ('MOTEUR_REGLES', 'M4', 'M5', 'M7')
                    AND COALESCE(e.ref_piece, '') NOT LIKE 'CAISSE-%'
                    AND COALESCE(e.ref_piece, '') NOT LIKE 'PAY-ACH-%'
                    AND (c.numero_compte LIKE '52%' OR c.numero_compte LIKE '53%' OR c.numero_compte LIKE '57%')
                    AND NOT EXISTS (
                      SELECT 1 FROM purchase_payments pp
                      WHERE pp.tenant_id = ${tenantId}
                        AND pp.reference = CONCAT('COMPTA-', COALESCE(e.num_ecriture, LEFT(e.id, 8)))
                    )
                   THEN l.montant_credit ELSE 0 END), 0) AS "sortiesDirectes30j"
          FROM compta_ecriture_ligne l
          INNER JOIN compta_ecriture e ON e.id = l.ecriture_id
          INNER JOIN compta_compte c ON c.id = l.compte_id
          WHERE e.tenant_id = ${tenantId}
            AND e.statut = 'VALIDEE'
            AND c.tenant_id = ${tenantId}
            AND c.numero_compte LIKE '5%'
          GROUP BY c.numero_compte, c.libelle
          ORDER BY c.numero_compte ASC
        `
        .catch(() => []),
      this.prisma.payment
        .aggregate({
          where: { tenantId, isCancelled: false, paymentDate: { gte: thirtyDaysAgo } },
          _sum: { amount: true },
        })
        .catch(() => ({ _sum: { amount: 0 } })),
      (this.prisma as any).purchasePayment
        ?.aggregate({
          where: { tenantId, paymentDate: { gte: thirtyDaysAgo } },
          _sum: { amount: true },
        })
        .catch(() => ({ _sum: { amount: 0 } })) ?? { _sum: { amount: 0 } },
      this.prisma.invoice
        .findMany({
          where: {
            tenantId,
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
          select: {
            id: true,
            number: true,
            totalTtc: true,
            amountPaid: true,
            dueDate: true,
            client: { select: { companyName: true } },
          },
          orderBy: { dueDate: 'asc' },
          take: 200,
        })
        .catch(() => []),
      (this.prisma as any).purchaseInvoice
        ?.findMany({
          where: {
            tenantId,
            status: { in: ['VALIDATED', 'PARTIALLY_PAID'] },
          },
          select: {
            id: true,
            internalNumber: true,
            supplierInvoiceRef: true,
            netAPayer: true,
            amountPaid: true,
            dueDate: true,
            supplier: { select: { name: true } },
          },
          orderBy: { dueDate: 'asc' },
          take: 200,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).fiscalTvaDeclaration
        ?.findMany({
          where: {
            tenantId,
            statut: { in: ['LIQUIDEE', 'DECLAREE', 'VALIDEE'] },
          },
          take: 50,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).expenseReport
        ?.findMany({
          where: {
            tenantId,
            status: { in: ['APPROVED', 'VALIDATED'] },
          },
          take: 100,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).rhCyclePaie
        ?.findMany({
          where: {
            tenantId,
            statut: { in: ['VALIDE', 'CLOTURE'] },
          },
          take: 24,
        })
        .catch(() => []) ?? [],
    ]);

    let soldeBanques = 0;
    let soldeCaisses = 0;
    let encaissementsCompta30j = 0;
    let decaissementsCompta30j = 0;
    const comptesTresorerieMap = new Map<
      string,
      { numeroCompte: string; libelle: string; solde: number }
    >();
    for (const g of classe5Groups || []) {
      const num = String(g.numeroCompte || '');
      if (!num) continue;
      const delta = Number(g.totalDebit || 0) - Number(g.totalCredit || 0);
      if (num.startsWith('52') || num.startsWith('53')) soldeBanques += delta;
      else if (num.startsWith('57')) soldeCaisses += delta;
      encaissementsCompta30j += Number(g.entreesDirectes30j || 0);
      decaissementsCompta30j += Number(g.sortiesDirectes30j || 0);
      const cur = comptesTresorerieMap.get(num) || {
        numeroCompte: num,
        libelle: g.libelle || num,
        solde: 0,
      };
      cur.solde += delta;
      comptesTresorerieMap.set(num, cur);
    }

    const soldeActuel = Math.round(soldeBanques + soldeCaisses);
    const encaissements30j =
      Math.round(Number(recentPaymentsAgg?._sum?.amount || 0)) + Math.round(encaissementsCompta30j);
    const decaissements30j =
      Math.round(Number(recentPurchasePaymentsAgg?._sum?.amount || 0)) +
      Math.round(decaissementsCompta30j);

    type BucketKey = 'ECHU' | 'J0_30' | 'J31_60' | 'J61_90';
    const buckets: Record<
      BucketKey,
      { key: BucketKey; label: string; entrees: number; sorties: number }
    > = {
      ECHU: { key: 'ECHU', label: 'Échu (En retard)', entrees: 0, sorties: 0 },
      J0_30: { key: 'J0_30', label: '0 à 30 jours', entrees: 0, sorties: 0 },
      J31_60: { key: 'J31_60', label: '31 à 60 jours', entrees: 0, sorties: 0 },
      J61_90: { key: 'J61_90', label: '61 à 90 jours', entrees: 0, sorties: 0 },
    };

    const getBucket = (dateVal: Date): BucketKey | null => {
      const t = dateVal.getTime();
      if (t < now.getTime()) return 'ECHU';
      if (t <= in30.getTime()) return 'J0_30';
      if (t <= in60.getTime()) return 'J31_60';
      if (t <= in90.getTime()) return 'J61_90';
      return null;
    };

    const echeancesEntrees: Array<{
      id: string;
      reference: string;
      tiers: string;
      dueDate: string;
      montant: number;
    }> = [];
    for (const inv of unpaidClientInvoices || []) {
      const restant = Math.max(
        0,
        Number(inv.totalTtc || 0) - Number(inv.amountPaid || 0),
      );
      if (restant <= 0 || !inv.dueDate) continue;
      const d = new Date(inv.dueDate);
      const b = getBucket(d);
      if (b) buckets[b].entrees += restant;
      echeancesEntrees.push({
        id: inv.id,
        reference: inv.number || inv.id.slice(0, 8),
        tiers: (inv as any).client?.companyName || (inv as any).client?.name || 'Client',
        dueDate: d.toISOString(),
        montant: Math.round(restant),
      });
    }

    const echeancesSorties: Array<{
      id: string;
      reference: string;
      tiers: string;
      dueDate: string;
      montant: number;
    }> = [];
    for (const pinv of unpaidPurchaseInvoices || []) {
      const restant = Math.max(
        0,
        Number(pinv.netAPayer || 0) - Number(pinv.amountPaid || 0),
      );
      if (restant <= 0 || !pinv.dueDate) continue;
      const d = new Date(pinv.dueDate);
      const b = getBucket(d);
      if (b) buckets[b].sorties += restant;
      echeancesSorties.push({
        id: pinv.id,
        reference: pinv.internalNumber || pinv.supplierInvoiceRef,
        tiers: pinv.supplier?.name || 'Fournisseur',
        dueDate: d.toISOString(),
        montant: Math.round(restant),
      });
    }

    // Liaison Trésorerie <- Fiscalité (TVA liquidées non payées)
    for (const tva of unpaidTvaDeclarations || []) {
      const montant = Number(tva.tvaAPayer || tva.soldeAPayer || 0);
      if (montant <= 0) continue;
      const d = tva.dateEcheance ? new Date(tva.dateEcheance) : new Date(now.getTime() + 15 * 86400000);
      const b = getBucket(d);
      if (b) buckets[b].sorties += montant;
      echeancesSorties.push({
        id: tva.id,
        reference: `TVA ${tva.periode || tva.mois || ''}/${tva.annee || ''}`.trim(),
        tiers: 'Administration Fiscale (DGI)',
        dueDate: d.toISOString(),
        montant: Math.round(montant),
      });
    }

    // Liaison Trésorerie <- Notes de Frais approuvées non remboursées
    for (const ndf of unpaidExpenseReports || []) {
      const montant = Number(ndf.totalAmount || ndf.montantTotal || 0);
      if (montant <= 0) continue;
      const d = ndf.updatedAt ? new Date(ndf.updatedAt) : now;
      const b = getBucket(d);
      if (b) buckets[b].sorties += montant;
      echeancesSorties.push({
        id: ndf.id,
        reference: ndf.reference || `NDF-${String(ndf.id).slice(0, 6)}`,
        tiers: 'Note de frais (Remboursement)',
        dueDate: d.toISOString(),
        montant: Math.round(montant),
      });
    }

    // Liaison Trésorerie <- Cycles de Paie validés (masse salariale à décaisser)
    for (const cyc of unpaidPayrollCycles || []) {
      const montant = Number(cyc.totalNetAPayer || cyc.netAPayer || 0);
      if (montant <= 0) continue;
      const d = cyc.datePaiement ? new Date(cyc.datePaiement) : new Date(now.getTime() + 10 * 86400000);
      const b = getBucket(d);
      if (b) buckets[b].sorties += montant;
      echeancesSorties.push({
        id: cyc.id,
        reference: `PAIE ${cyc.mois || ''}/${cyc.annee || ''}`.trim(),
        tiers: 'Salaires & Charges sociales (RH)',
        dueDate: d.toISOString(),
        montant: Math.round(montant),
      });
    }

    let runningBalance = soldeActuel;
    const horizons = (['ECHU', 'J0_30', 'J31_60', 'J61_90'] as BucketKey[]).map((k) => {
      const b = buckets[k];
      const entrees = Math.round(b.entrees);
      const sorties = Math.round(b.sorties);
      const fluxNet = entrees - sorties;
      runningBalance += fluxNet;
      return {
        key: b.key,
        label: b.label,
        entrees,
        sorties,
        fluxNet,
        soldeCumule: Math.round(runningBalance),
      };
    });

    return {
      generatedAt: now.toISOString(),
      soldeBanques: Math.round(soldeBanques),
      soldeCaisses: Math.round(soldeCaisses),
      soldeActuel,
      encaissements30j,
      decaissements30j,
      fluxNet30j: encaissements30j - decaissements30j,
      soldePrevisionnel90j: Math.round(runningBalance),
      comptesTresorerie: Array.from(comptesTresorerieMap.values())
        .map((c) => ({ ...c, solde: Math.round(c.solde) }))
        .sort((a, b) => a.numeroCompte.localeCompare(b.numeroCompte)),
      horizons,
      echeancesEntrees: echeancesEntrees.slice(0, 20),
      echeancesSorties: echeancesSorties.slice(0, 20),
    };
  }

  // =========================================================================
  // JOURNAL DE CAISSE QUOTIDIEN & PORTEFEUILLES MOBILE MONEY (V2.2)
  // =========================================================================

  async listCashSessions(tenantId: string) {
    return (this.prisma as any).cashRegisterSession.findMany({
      where: { tenantId },
      include: {
        movements: { orderBy: { createdAt: 'desc' }, take: 30 },
      },
      orderBy: [{ statut: 'desc' }, { dateSession: 'desc' }],
      take: 30,
    });
  }

  async openCashSession(
    tenantId: string,
    userId: string | null,
    body: {
      codeCaisse: string;
      libelle: string;
      typeCompte?: 'CAISSE' | 'MOBILE_MONEY';
      operateur?: string;
      soldeOuverture?: number;
      notes?: string;
    },
  ) {
    const code = String(body.codeCaisse || 'CAISSE-01').trim().toUpperCase();
    const libelle = String(body.libelle || 'Caisse Principale').trim();
    const soldeOuverture = Math.max(0, Number(body.soldeOuverture || 0));

    return (this.prisma as any).cashRegisterSession.create({
      data: {
        tenantId,
        codeCaisse: code,
        libelle,
        typeCompte: body.typeCompte === 'MOBILE_MONEY' ? 'MOBILE_MONEY' : 'CAISSE',
        operateur: body.operateur?.trim() || null,
        soldeOuverture,
        totalEntrees: 0,
        totalSorties: 0,
        soldeTheorique: soldeOuverture,
        statut: 'OUVERTE',
        notes: body.notes?.trim() || null,
        openedBy: userId,
      },
      include: { movements: true },
    });
  }

  async addCashMovement(
    tenantId: string,
    sessionId: string,
    userId: string | null,
    body: {
      sens: 'ENTREE' | 'SORTIE';
      montant: number;
      libelle: string;
      reference?: string;
      mode?: string;
    },
  ) {
    const session = await (this.prisma as any).cashRegisterSession.findFirst({
      where: { id: sessionId, tenantId },
    });
    if (!session) {
      throw new Error('Session de caisse introuvable.');
    }
    if (session.statut !== 'OUVERTE') {
      throw new Error('Cette session de caisse est déjà clôturée.');
    }
    const montant = Math.max(1, Number(body.montant || 0));
    const sens = body.sens === 'SORTIE' ? 'SORTIE' : 'ENTREE';

    await (this.prisma as any).cashRegisterMovement.create({
      data: {
        sessionId: session.id,
        tenantId,
        sens,
        montant,
        libelle: String(body.libelle || 'Mouvement de caisse').trim(),
        reference: body.reference?.trim() || null,
        mode: body.mode || (session.typeCompte === 'MOBILE_MONEY' ? 'MOBILE_MONEY' : 'ESPECES'),
        createdBy: userId,
      },
    });

    const totalEntrees = Number(session.totalEntrees || 0) + (sens === 'ENTREE' ? montant : 0);
    const totalSorties = Number(session.totalSorties || 0) + (sens === 'SORTIE' ? montant : 0);
    const soldeTheorique = Number(session.soldeOuverture || 0) + totalEntrees - totalSorties;

    return (this.prisma as any).cashRegisterSession.update({
      where: { id: session.id },
      data: {
        totalEntrees,
        totalSorties,
        soldeTheorique,
      },
      include: { movements: { orderBy: { createdAt: 'desc' }, take: 30 } },
    });
  }

  async closeCashSession(
    tenantId: string,
    sessionId: string,
    body: { soldeReelCompte: number; notes?: string },
  ) {
    const session = await (this.prisma as any).cashRegisterSession.findFirst({
      where: { id: sessionId, tenantId },
    });
    if (!session) {
      throw new Error('Session de caisse introuvable.');
    }
    const soldeReel = Math.max(0, Number(body.soldeReelCompte || 0));
    const ecart = Math.round(soldeReel - Number(session.soldeTheorique || 0));

    const closed = await (this.prisma as any).cashRegisterSession.update({
      where: { id: session.id },
      data: {
        soldeReelCompte: soldeReel,
        ecart,
        statut: 'CLOTUREE',
        closedAt: new Date(),
        ...(body.notes?.trim() ? { notes: body.notes.trim() } : {}),
      },
      include: { movements: { orderBy: { createdAt: 'desc' }, take: 30 } },
    });

    // Liaison automatique Clôture de Caisse / Mobile Money -> Comptabilité (571/521 & écart 658/758)
    let accountingEntryId: string | null = null;
    try {
      const totalEntrees = Math.round(Number(session.totalEntrees || 0));
      const totalSorties = Math.round(Number(session.totalSorties || 0));
      if (totalEntrees > 0 || totalSorties > 0 || ecart !== 0) {
        const closeDate = new Date();
        const exercice = await (this.prisma as any).comptaExercice?.findFirst({
          where: {
            tenantId,
            statut: 'OUVERT',
            dateDebut: { lte: closeDate },
            dateFin: { gte: closeDate },
          },
        });
        if (exercice) {
          const isMobile = session.typeCompte === 'MOBILE_MONEY';
          const [periode, journal] = await Promise.all([
            (this.prisma as any).comptaPeriode?.findFirst({
              where: {
                exerciceId: exercice.id,
                dateDebut: { lte: closeDate },
                dateFin: { gte: closeDate },
              },
            }),
            (this.prisma as any).comptaJournal?.findFirst({
              where: {
                tenantId,
                codeJournal: { in: isMobile ? ['BQ', 'BNQ', 'CA', 'OD'] : ['CA', 'CAI', 'OD'] },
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
            const caisseAcc = await findAcc(isMobile ? ['521', '53', '571'] : ['571', '57']);
            const contrepartieAcc = await findAcc(['585', '58', '471', '411']);
            const maliAcc = await findAcc(['658', '65']);
            const boniAcc = await findAcc(['758', '75']);

            const lignesData: any[] = [];
            let ordre = 1;
            if (caisseAcc && contrepartieAcc) {
              if (totalEntrees > 0) {
                lignesData.push(
                  {
                    ordre: ordre++,
                    compteId: caisseAcc.id,
                    libelleLigne: `Encaissements ${session.codeCaisse} (${session.libelle})`,
                    montantDebit: totalEntrees,
                    montantCredit: 0,
                  },
                  {
                    ordre: ordre++,
                    compteId: contrepartieAcc.id,
                    libelleLigne: `Contrepartie encaissements ${session.codeCaisse}`,
                    montantDebit: 0,
                    montantCredit: totalEntrees,
                  },
                );
              }
              if (totalSorties > 0) {
                lignesData.push(
                  {
                    ordre: ordre++,
                    compteId: contrepartieAcc.id,
                    libelleLigne: `Décaissements ${session.codeCaisse} (${session.libelle})`,
                    montantDebit: totalSorties,
                    montantCredit: 0,
                  },
                  {
                    ordre: ordre++,
                    compteId: caisseAcc.id,
                    libelleLigne: `Sorties caisse ${session.codeCaisse}`,
                    montantDebit: 0,
                    montantCredit: totalSorties,
                  },
                );
              }
              if (ecart < 0 && maliAcc) {
                const absEcart = Math.abs(ecart);
                lignesData.push(
                  {
                    ordre: ordre++,
                    compteId: maliAcc.id,
                    libelleLigne: `Mali / Écart négatif de caisse ${session.codeCaisse}`,
                    montantDebit: absEcart,
                    montantCredit: 0,
                  },
                  {
                    ordre: ordre++,
                    compteId: caisseAcc.id,
                    libelleLigne: `Régularisation écart caisse ${session.codeCaisse}`,
                    montantDebit: 0,
                    montantCredit: absEcart,
                  },
                );
              } else if (ecart > 0 && boniAcc) {
                lignesData.push(
                  {
                    ordre: ordre++,
                    compteId: caisseAcc.id,
                    libelleLigne: `Boni / Excédent de caisse ${session.codeCaisse}`,
                    montantDebit: ecart,
                    montantCredit: 0,
                  },
                  {
                    ordre: ordre++,
                    compteId: boniAcc.id,
                    libelleLigne: `Régularisation excédent caisse ${session.codeCaisse}`,
                    montantDebit: 0,
                    montantCredit: ecart,
                  },
                );
              }
            }

            if (lignesData.length >= 2) {
              const entry = await (this.prisma as any).comptaEcriture.create({
                data: {
                  tenantId,
                  exerciceId: exercice.id,
                  periodeId: periode.id,
                  journalId: journal.id,
                  dateEcriture: closeDate,
                  refPiece: `CAISSE-${session.codeCaisse}`,
                  datePiece: closeDate,
                  libelle: `Clôture ${session.typeCompte === 'MOBILE_MONEY' ? 'Mobile Money' : 'Caisse'} ${session.codeCaisse} (${session.libelle})`,
                  statut: 'EN_ATTENTE_VALIDATION',
                  origine: 'MANUELLE',
                  saisiPar: tenantId,
                  creePar: tenantId,
                  lignes: { create: lignesData },
                },
              });
              accountingEntryId = entry.id;
            }
          }
        }
      }
    } catch {
      // Ne bloque pas la clôture de caisse si aucun exercice comptable n'est ouvert
    }

    return { ...closed, accountingEntryId };
  }
}
