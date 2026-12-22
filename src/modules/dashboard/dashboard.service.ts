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
    ]);

    const revenueHt = this.sumRevenueHt(periodInvoices);
    const previousRevenueHt = this.sumRevenueHt(previousInvoices);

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
      lignesClasse5,
      recentPayments,
      recentPurchasePayments,
      unpaidClientInvoices,
      unpaidPurchaseInvoices,
    ] = await Promise.all([
      (this.prisma as any).comptaEcritureLigne
        ?.findMany({
          where: {
            ecriture: { tenantId, statut: 'VALIDEE' },
            compte: { numeroCompte: { startsWith: '5' } },
          },
          include: { compte: { select: { numeroCompte: true, libelle: true } } },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).payment
        ?.findMany({
          where: { tenantId, paidAt: { gte: thirtyDaysAgo } },
          select: { amount: true },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).purchasePayment
        ?.findMany({
          where: { tenantId, paymentDate: { gte: thirtyDaysAgo } },
          select: { amount: true },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).invoice
        ?.findMany({
          where: {
            tenantId,
            status: { in: ['SENT', 'PARTIALLY_PAID', 'OVERDUE'] },
          },
          include: { client: { select: { name: true } } },
          orderBy: { dueDate: 'asc' },
          take: 200,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).purchaseInvoice
        ?.findMany({
          where: {
            tenantId,
            status: { in: ['VALIDATED', 'PARTIALLY_PAID'] },
          },
          include: { supplier: { select: { name: true } } },
          orderBy: { dueDate: 'asc' },
          take: 200,
        })
        .catch(() => []) ?? [],
    ]);

    let soldeBanques = 0;
    let soldeCaisses = 0;
    const comptesTresorerieMap = new Map<
      string,
      { numeroCompte: string; libelle: string; solde: number }
    >();
    for (const l of lignesClasse5 || []) {
      const num = String(l.compte?.numeroCompte || '');
      const delta = Number(l.montantDebit || 0) - Number(l.montantCredit || 0);
      if (num.startsWith('52') || num.startsWith('53')) soldeBanques += delta;
      else if (num.startsWith('57')) soldeCaisses += delta;
      const cur = comptesTresorerieMap.get(num) || {
        numeroCompte: num,
        libelle: l.compte?.libelle || num,
        solde: 0,
      };
      cur.solde += delta;
      comptesTresorerieMap.set(num, cur);
    }

    const soldeActuel = Math.round(soldeBanques + soldeCaisses);
    const encaissements30j = Math.round(
      (recentPayments || []).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
    );
    const decaissements30j = Math.round(
      (recentPurchasePayments || []).reduce((s: number, p: any) => s + Number(p.amount || 0), 0),
    );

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
        tiers: inv.client?.name || 'Client',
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
}
