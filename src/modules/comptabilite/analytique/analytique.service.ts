import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

@Injectable()
export class AnalytiqueService {
  constructor(private readonly prisma: PrismaService) {}

  async listSections(tenantId: string) {
    return (this.prisma as any).comptaSectionAnalytique.findMany({
      where: { tenantId },
      orderBy: [{ actif: 'desc' }, { code: 'asc' }],
    });
  }

  async createSection(
    tenantId: string,
    body: { code: string; libelle: string; actif?: boolean },
  ) {
    const code = String(body.code || '').trim().toUpperCase();
    const libelle = String(body.libelle || '').trim();
    if (!code || !libelle) {
      throw new BadRequestException('Le code et le libellé de la section analytique sont requis.');
    }

    const exists = await (this.prisma as any).comptaSectionAnalytique.findUnique({
      where: { tenantId_code: { tenantId, code } },
    });
    if (exists) {
      throw new ConflictException(`La section analytique ${code} existe déjà.`);
    }

    return (this.prisma as any).comptaSectionAnalytique.create({
      data: {
        tenantId,
        code,
        libelle,
        actif: body.actif !== undefined ? Boolean(body.actif) : true,
      },
    });
  }

  async updateSection(
    tenantId: string,
    id: string,
    body: { code?: string; libelle?: string; actif?: boolean },
  ) {
    const existing = await (this.prisma as any).comptaSectionAnalytique.findFirst({
      where: { id, tenantId },
    });
    if (!existing) {
      throw new NotFoundException('Section analytique introuvable.');
    }

    const nextCode = body.code !== undefined ? body.code.trim().toUpperCase() : undefined;
    if (nextCode && nextCode !== existing.code) {
      const dup = await (this.prisma as any).comptaSectionAnalytique.findUnique({
        where: { tenantId_code: { tenantId, code: nextCode } },
      });
      if (dup && dup.id !== id) {
        throw new ConflictException(`La section analytique ${nextCode} existe déjà.`);
      }
    }

    return (this.prisma as any).comptaSectionAnalytique.update({
      where: { id },
      data: {
        ...(nextCode ? { code: nextCode } : {}),
        ...(body.libelle?.trim() ? { libelle: body.libelle.trim() } : {}),
        ...(body.actif !== undefined ? { actif: Boolean(body.actif) } : {}),
      },
    });
  }

  async upsertBudget(
    tenantId: string,
    body: {
      sectionAnalytiqueId: string;
      exerciceAnnee: number;
      axe?: string;
      budgetProduits: number;
      budgetCharges: number;
      notes?: string;
    },
  ) {
    const section = await (this.prisma as any).comptaSectionAnalytique.findFirst({
      where: { id: body.sectionAnalytiqueId, tenantId },
    });
    if (!section) {
      throw new NotFoundException('Section analytique introuvable.');
    }

    const annee = Number(body.exerciceAnnee) || new Date().getFullYear();
    return (this.prisma as any).comptaBudgetAnalytique.upsert({
      where: {
        tenantId_sectionAnalytiqueId_exerciceAnnee: {
          tenantId,
          sectionAnalytiqueId: section.id,
          exerciceAnnee: annee,
        },
      },
      update: {
        axe: body.axe || 'PROJET',
        budgetProduits: Math.max(0, Number(body.budgetProduits || 0)),
        budgetCharges: Math.max(0, Number(body.budgetCharges || 0)),
        notes: body.notes?.trim() || null,
      },
      create: {
        tenantId,
        sectionAnalytiqueId: section.id,
        exerciceAnnee: annee,
        axe: body.axe || 'PROJET',
        budgetProduits: Math.max(0, Number(body.budgetProduits || 0)),
        budgetCharges: Math.max(0, Number(body.budgetCharges || 0)),
        notes: body.notes?.trim() || null,
      },
    });
  }

  async getTableauBord(tenantId: string, anneeParam?: number) {
    const annee = Number(anneeParam) || new Date().getFullYear();
    const startOfYear = new Date(`${annee}-01-01T00:00:00.000Z`);
    const endOfYear = new Date(`${annee}-12-31T23:59:59.999Z`);

    const [sections, budgets, lignes] = await Promise.all([
      (this.prisma as any).comptaSectionAnalytique.findMany({
        where: { tenantId },
        orderBy: { code: 'asc' },
      }),
      (this.prisma as any).comptaBudgetAnalytique
        ?.findMany({
          where: { tenantId, exerciceAnnee: annee },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).comptaEcritureLigne
        ?.findMany({
          where: {
            sectionAnalytiqueId: { not: null },
            ecriture: {
              tenantId,
              statut: 'VALIDEE',
              dateEcriture: { gte: startOfYear, lte: endOfYear },
            },
          },
          include: {
            compte: { select: { numeroCompte: true } },
          },
        })
        .catch(() => []) ?? [],
    ]);

    const budgetBySection = new Map<string, any>();
    for (const b of budgets || []) {
      budgetBySection.set(b.sectionAnalytiqueId, b);
    }

    const actuals = new Map<string, { produits: number; charges: number; nbLignes: number }>();
    for (const l of lignes || []) {
      const sid = l.sectionAnalytiqueId;
      if (!sid) continue;
      const num = String(l.compte?.numeroCompte || '');
      const cur = actuals.get(sid) || { produits: 0, charges: 0, nbLignes: 0 };
      const debit = Number(l.montantDebit || 0);
      const credit = Number(l.montantCredit || 0);
      if (num.startsWith('7')) {
        cur.produits += credit - debit;
        cur.nbLignes++;
      } else if (num.startsWith('6')) {
        cur.charges += debit - credit;
        cur.nbLignes++;
      }
      actuals.set(sid, cur);
    }

    const rows = (sections || []).map((s: any) => {
      const b = budgetBySection.get(s.id);
      const a = actuals.get(s.id) || { produits: 0, charges: 0, nbLignes: 0 };
      const budgetProduits = Math.round(Number(b?.budgetProduits || 0));
      const budgetCharges = Math.round(Number(b?.budgetCharges || 0));
      const realiseProduits = Math.round(a.produits);
      const realiseCharges = Math.round(a.charges);
      const margePrevue = budgetProduits - budgetCharges;
      const margeRealisee = realiseProduits - realiseCharges;
      const ecartMarge = margeRealisee - margePrevue;
      const tauxConsommationCharges =
        budgetCharges > 0 ? Math.round((realiseCharges / budgetCharges) * 1000) / 10 : null;
      const tauxRealisationProduits =
        budgetProduits > 0 ? Math.round((realiseProduits / budgetProduits) * 1000) / 10 : null;

      return {
        sectionId: s.id,
        code: s.code,
        libelle: s.libelle,
        actif: s.actif,
        axe: b?.axe || 'PROJET',
        notes: b?.notes || null,
        budgetProduits,
        realiseProduits,
        ecartProduits: realiseProduits - budgetProduits,
        budgetCharges,
        realiseCharges,
        ecartCharges: realiseCharges - budgetCharges,
        margePrevue,
        margeRealisee,
        ecartMarge,
        tauxRealisationProduits,
        tauxConsommationCharges,
        nbLignes: a.nbLignes,
      };
    });

    const totaux = rows.reduce(
      (acc: any, r: any) => ({
        budgetProduits: acc.budgetProduits + r.budgetProduits,
        realiseProduits: acc.realiseProduits + r.realiseProduits,
        budgetCharges: acc.budgetCharges + r.budgetCharges,
        realiseCharges: acc.realiseCharges + r.realiseCharges,
        margePrevue: acc.margePrevue + r.margePrevue,
        margeRealisee: acc.margeRealisee + r.margeRealisee,
      }),
      {
        budgetProduits: 0,
        realiseProduits: 0,
        budgetCharges: 0,
        realiseCharges: 0,
        margePrevue: 0,
        margeRealisee: 0,
      },
    );

    return {
      annee,
      totaux,
      sections: rows,
    };
  }
}

