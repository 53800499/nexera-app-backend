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
  CreateFixedAssetDto,
  DisposeFixedAssetDto,
  PostAnnualDepreciationsDto,
  UpdateFixedAssetDto,
} from './dto/immobilisations.dto';

const DEFAULT_ACCOUNTS: Record<
  string,
  { asset: string; amort: string; expense: string; life: number; method: string }
> = {
  INCORPORELLE: { asset: '213000', amort: '281300', expense: '681200', life: 3, method: 'LINEAIRE' },
  TERRAIN: { asset: '222000', amort: '282000', expense: '681300', life: 1, method: 'NON_AMORTISSABLE' },
  BATIMENT: { asset: '231000', amort: '283100', expense: '681300', life: 20, method: 'LINEAIRE' },
  MATERIEL_OUTILLAGE: { asset: '241000', amort: '284100', expense: '681300', life: 5, method: 'LINEAIRE' },
  MATERIEL_BUREAU_INFO: { asset: '244200', amort: '284400', expense: '681300', life: 4, method: 'LINEAIRE' },
  MATERIEL_TRANSPORT: { asset: '245000', amort: '284500', expense: '681300', life: 5, method: 'LINEAIRE' },
  FINANCIERE: { asset: '261000', amort: '296000', expense: '687000', life: 1, method: 'NON_AMORTISSABLE' },
};

@Injectable()
export class ImmobilisationsService {
  private readonly logger = new Logger(ImmobilisationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly reverseSyncService?: ComptaReverseSyncService,
  ) {}

  private async generateCode(tenantId: string): Promise<string> {
    const count = await (this.prisma as any).fixedAsset.count({ where: { tenantId } });
    for (let i = 1; i <= 50; i++) {
      const candidate = `IMM-${String(count + i).padStart(4, '0')}`;
      const exists = await (this.prisma as any).fixedAsset.findFirst({
        where: { tenantId, code: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
    }
    return `IMM-${String(Date.now()).slice(-4)}`;
  }

  private buildSchedule(params: {
    serviceDate: Date;
    acquisitionValue: number;
    residualValue: number;
    usefulLifeYears: number;
    method: string;
  }) {
    const { serviceDate, acquisitionValue, residualValue, usefulLifeYears, method } = params;
    if (method === 'NON_AMORTISSABLE' || usefulLifeYears <= 0) {
      return [];
    }

    const base = Math.max(0, acquisitionValue - residualValue);
    if (base <= 0) return [];

    const startYear = serviceDate.getFullYear();
    const endOfStartYear = new Date(Date.UTC(startYear, 11, 31));
    const msPerDay = 24 * 3600 * 1000;
    const daysFirstYear = Math.min(
      365,
      Math.max(1, Math.floor((endOfStartYear.getTime() - serviceDate.getTime()) / msPerDay) + 1),
    );
    const firstYearRatio = daysFirstYear / 365;

    const linearRate = 1 / usefulLifeYears;
    const coeff = usefulLifeYears <= 4 ? 1.5 : usefulLifeYears <= 6 ? 2.0 : 2.5;
    const degressiveRate = linearRate * coeff;

    const rows: Array<{
      fiscalYear: number;
      openingVnc: number;
      annualAmount: number;
      cumulatedAmount: number;
      closingVnc: number;
    }> = [];

    let cumulated = 0;
    let remainingBase = base;
    const maxYears = firstYearRatio < 0.999 ? usefulLifeYears + 1 : usefulLifeYears;

    for (let i = 0; i < maxYears && remainingBase > 0.5; i++) {
      const fiscalYear = startYear + i;
      const openingVnc = Math.round((acquisitionValue - cumulated) * 100) / 100;
      const yearsLeft = Math.max(1, maxYears - i);

      let annual = 0;
      if (i === maxYears - 1) {
        annual = remainingBase;
      } else if (method === 'DEGRESSIF') {
        const degAmount = remainingBase * degressiveRate * (i === 0 ? firstYearRatio : 1);
        const linAmount = remainingBase / yearsLeft;
        annual = Math.max(degAmount, linAmount);
      } else {
        annual = base * linearRate * (i === 0 ? firstYearRatio : 1);
      }

      annual = Math.min(remainingBase, Math.round(annual));
      cumulated = Math.round(cumulated + annual);
      remainingBase = Math.max(0, Math.round(base - cumulated));
      const closingVnc = Math.max(residualValue, Math.round(acquisitionValue - cumulated));

      rows.push({
        fiscalYear,
        openingVnc,
        annualAmount: annual,
        cumulatedAmount: cumulated,
        closingVnc,
      });
    }

    return rows;
  }

  async listAssets(
    tenantId: string,
    params?: { search?: string; category?: string; status?: string },
  ) {
    if (this.reverseSyncService && tenantId) {
      await this.reverseSyncService.ensureTenantSynced(tenantId, 'SYSTEM_IMMO_SYNC');
    }
    const where: any = { tenantId };
    if (params?.category && params.category !== 'ALL') where.category = params.category;
    if (params?.status && params.status !== 'ALL') where.status = params.status;
    if (params?.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { code: { contains: q, mode: 'insensitive' } },
        { location: { contains: q, mode: 'insensitive' } },
        { serialNumber: { contains: q, mode: 'insensitive' } },
      ];
    }

    const assets = await (this.prisma as any).fixedAsset.findMany({
      where,
      include: {
        depreciations: { orderBy: { fiscalYear: 'asc' } },
      },
      orderBy: [{ acquisitionDate: 'desc' }, { createdAt: 'desc' }],
    });

    return (assets || []).map((a: any) => {
      const posted = (a.depreciations || []).filter((d: any) => d.status === 'POSTED');
      const cumulatedPosted = posted.reduce(
        (s: number, d: any) => s + Number(d.annualAmount || 0),
        0,
      );
      const currentVnc = Math.max(
        Number(a.residualValue || 0),
        Math.round(Number(a.acquisitionValue || 0) - cumulatedPosted),
      );
      return {
        ...a,
        cumulatedPosted: Math.round(cumulatedPosted),
        currentVnc,
      };
    });
  }

  async getSummary(tenantId: string) {
    const assets = await this.listAssets(tenantId);
    const currentYear = new Date().getFullYear();

    let valeurBruteActive = 0;
    let amortissementsCumules = 0;
    let vncTotale = 0;
    let dotationAnneeEnCours = 0;
    let dotationsEnAttenteCount = 0;
    let actifsCount = 0;
    let cedesCount = 0;

    for (const a of assets) {
      if (a.status === 'ACTIVE') {
        actifsCount++;
        valeurBruteActive += Number(a.acquisitionValue || 0);
        amortissementsCumules += Number(a.cumulatedPosted || 0);
        vncTotale += Number(a.currentVnc || 0);

        const currentLine = (a.depreciations || []).find(
          (d: any) => d.fiscalYear === currentYear,
        );
        if (currentLine) {
          dotationAnneeEnCours += Number(currentLine.annualAmount || 0);
          if (currentLine.status === 'PLANNED') dotationsEnAttenteCount++;
        }
      } else {
        cedesCount++;
      }
    }

    return {
      currentYear,
      totalAssets: assets.length,
      actifsCount,
      cedesCount,
      valeurBruteActive: Math.round(valeurBruteActive),
      amortissementsCumules: Math.round(amortissementsCumules),
      vncTotale: Math.round(vncTotale),
      dotationAnneeEnCours: Math.round(dotationAnneeEnCours),
      dotationsEnAttenteCount,
    };
  }

  async createAsset(
    tenantId: string,
    userId: string | null,
    dto: CreateFixedAssetDto,
  ) {
    const category = dto.category || 'MATERIEL_BUREAU_INFO';
    const defaults = DEFAULT_ACCOUNTS[category] || DEFAULT_ACCOUNTS.MATERIEL_BUREAU_INFO;
    const acquisitionDate = new Date(dto.acquisitionDate);
    const serviceDate = dto.serviceDate ? new Date(dto.serviceDate) : acquisitionDate;
    const acquisitionValue = Number(dto.acquisitionValue);
    const residualValue = Number(dto.residualValue || 0);

    if (residualValue >= acquisitionValue) {
      throw new BadRequestException(
        'La valeur résiduelle doit être strictement inférieure à la valeur d’acquisition.',
      );
    }

    const usefulLifeYears = dto.usefulLifeYears ?? defaults.life;
    const depreciationMethod = dto.depreciationMethod || defaults.method;
    const code = dto.code?.trim() || (await this.generateCode(tenantId));

    const schedule = this.buildSchedule({
      serviceDate,
      acquisitionValue,
      residualValue,
      usefulLifeYears,
      method: depreciationMethod,
    });

    return (this.prisma as any).fixedAsset.create({
      data: {
        tenantId,
        code,
        name: dto.name.trim(),
        category,
        acquisitionDate,
        serviceDate,
        acquisitionValue,
        residualValue,
        usefulLifeYears,
        depreciationMethod,
        assetAccount: dto.assetAccount?.trim() || defaults.asset,
        depreciationAccount: dto.depreciationAccount?.trim() || defaults.amort,
        expenseAccount: dto.expenseAccount?.trim() || defaults.expense,
        location: dto.location?.trim() || null,
        serialNumber: dto.serialNumber?.trim() || null,
        supplierName: dto.supplierName?.trim() || null,
        status: 'ACTIVE',
        notes: dto.notes?.trim() || null,
        createdBy: userId,
        depreciations: {
          create: schedule.map((r) => ({
            fiscalYear: r.fiscalYear,
            openingVnc: r.openingVnc,
            annualAmount: r.annualAmount,
            cumulatedAmount: r.cumulatedAmount,
            closingVnc: r.closingVnc,
            status: 'PLANNED',
          })),
        },
      },
      include: { depreciations: { orderBy: { fiscalYear: 'asc' } } },
    });
  }

  /**
   * Génère les écritures comptables de dotation aux amortissements (Débit 681 / Crédit 28x)
   * pour l'exercice fiscal choisi et passe les lignes correspondantes à POSTED.
   */
  async postAnnualDepreciations(
    tenantId: string,
    userId: string | null,
    dto: PostAnnualDepreciationsDto,
  ) {
    const year = Number(dto.fiscalYear);
    const plannedLines = await (this.prisma as any).fixedAssetDepreciation.findMany({
      where: {
        fiscalYear: year,
        status: 'PLANNED',
        asset: { tenantId, status: 'ACTIVE' },
      },
      include: { asset: true },
    });

    if (!plannedLines || plannedLines.length === 0) {
      throw new BadRequestException(
        `Aucune dotation planifiée en attente pour l’exercice ${year}.`,
      );
    }

    const totalDotation = plannedLines.reduce(
      (s: number, l: any) => s + Number(l.annualAmount || 0),
      0,
    );

    let accountingEntryId: string | null = null;
    try {
      const clotureDate = new Date(Date.UTC(year, 11, 31));
      const exercice = await (this.prisma as any).comptaExercice?.findFirst({
        where: {
          tenantId,
          statut: 'OUVERT',
          dateDebut: { lte: clotureDate },
          dateFin: { gte: clotureDate },
        },
      });
      if (exercice) {
        const [periode, journal] = await Promise.all([
          (this.prisma as any).comptaPeriode?.findFirst({
            where: {
              exerciceId: exercice.id,
              dateDebut: { lte: clotureDate },
              dateFin: { gte: clotureDate },
            },
          }),
          (this.prisma as any).comptaJournal?.findFirst({
            where: { tenantId, codeJournal: { in: ['OD', 'AN'] } },
            orderBy: { codeJournal: 'desc' },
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

          const dotationAcc = await findAcc(['6813', '6812', '681']);
          const amortAcc = await findAcc(['2844', '284', '283', '281', '28']);

          if (dotationAcc && amortAcc) {
            const createdEntry = await (this.prisma as any).comptaEcriture.create({
              data: {
                tenantId,
                exerciceId: exercice.id,
                periodeId: periode.id,
                journalId: journal.id,
                dateEcriture: clotureDate,
                refPiece: `AMORT-${year}`,
                datePiece: clotureDate,
                libelle: `Dotations aux amortissements exercice ${year} (${plannedLines.length} immobilisation(s))`,
                statut: 'EN_ATTENTE_VALIDATION',
                origine: 'MANUELLE',
                saisiPar: userId || tenantId,
                creePar: userId || tenantId,
                lignes: {
                  create: [
                    {
                      ordre: 1,
                      compteId: dotationAcc.id,
                      libelleLigne: `Dotations aux amortissements ${year}`,
                      montantDebit: Math.round(totalDotation),
                      montantCredit: 0,
                    },
                    {
                      ordre: 2,
                      compteId: amortAcc.id,
                      libelleLigne: `Amortissements cumulés ${year}`,
                      montantDebit: 0,
                      montantCredit: Math.round(totalDotation),
                    },
                  ],
                },
              },
            });
            accountingEntryId = createdEntry.id;
          }
        }
      }
    } catch (err: any) {
      this.logger.warn(`[Immobilisations -> Comptabilité] Écriture ignorée : ${err?.message}`);
    }

    const now = new Date();
    await (this.prisma as any).fixedAssetDepreciation.updateMany({
      where: { id: { in: plannedLines.map((l: any) => l.id) } },
      data: {
        status: 'POSTED',
        accountingEntryId,
        postedAt: now,
      },
    });

    return {
      success: true,
      fiscalYear: year,
      count: plannedLines.length,
      totalDotation: Math.round(totalDotation),
      accountingEntryId,
      message: `${plannedLines.length} dotation(s) comptabilisée(s) pour ${year} (${Math.round(totalDotation).toLocaleString('fr-FR')} FCFA).${accountingEntryId ? ' Écriture OD (681/28x) transmise en file de validation Comptabilité.' : ''}`,
    };
  }

  async updateAsset(tenantId: string, id: string, dto: UpdateFixedAssetDto) {
    const asset = await (this.prisma as any).fixedAsset.findFirst({
      where: { id, tenantId },
    });
    if (!asset) {
      throw new NotFoundException('Immobilisation introuvable.');
    }

    const updated = await (this.prisma as any).fixedAsset.update({
      where: { id: asset.id },
      data: {
        ...(dto.name?.trim() ? { name: dto.name.trim() } : {}),
        ...(dto.location !== undefined ? { location: dto.location?.trim() || null } : {}),
        ...(dto.serialNumber !== undefined ? { serialNumber: dto.serialNumber?.trim() || null } : {}),
        ...(dto.supplierName !== undefined ? { supplierName: dto.supplierName?.trim() || null } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
      },
    });

    return {
      success: true,
      asset: updated,
      message: `Fiche immobilisation « ${updated.name} » mise à jour.`,
    };
  }

  async disposeAsset(tenantId: string, id: string, dto: DisposeFixedAssetDto) {
    const asset = await (this.prisma as any).fixedAsset.findFirst({
      where: { id, tenantId },
      include: { depreciations: true },
    });
    if (!asset) {
      throw new NotFoundException('Immobilisation introuvable.');
    }
    if (asset.status !== 'ACTIVE') {
      throw new BadRequestException('Cette immobilisation est déjà sortie de l’actif.');
    }

    const posted = (asset.depreciations || []).filter((d: any) => d.status === 'POSTED');
    const cumulated = posted.reduce((s: number, d: any) => s + Number(d.annualAmount || 0), 0);
    const vnc = Math.max(0, Math.round(Number(asset.acquisitionValue) - cumulated));
    const plusOuMoinsValue = Math.round(Number(dto.disposalAmount) - vnc);

    const updated = await (this.prisma as any).fixedAsset.update({
      where: { id: asset.id },
      data: {
        status: dto.mode || 'DISPOSED',
        disposalDate: new Date(dto.disposalDate),
        disposalAmount: Number(dto.disposalAmount),
        notes: dto.notes ? `${asset.notes ? asset.notes + '\n' : ''}${dto.notes}` : asset.notes,
      },
    });

    // Liaison automatique Comptabilité & Note 3D : sortie d'actif SYSCOHADA (28* + 812 / 2* et 485 / 822)
    let accountingEntryId: string | null = null;
    try {
      const dispDate = new Date(dto.disposalDate);
      const exercice = await (this.prisma as any).comptaExercice?.findFirst({
        where: {
          tenantId,
          statut: 'OUVERT',
          dateDebut: { lte: dispDate },
          dateFin: { gte: dispDate },
        },
      });
      if (exercice) {
        const [periode, journal] = await Promise.all([
          (this.prisma as any).comptaPeriode?.findFirst({
            where: {
              exerciceId: exercice.id,
              dateDebut: { lte: dispDate },
              dateFin: { gte: dispDate },
            },
          }),
          (this.prisma as any).comptaJournal?.findFirst({
            where: { tenantId, codeJournal: { in: ['OD', 'AN'] } },
            orderBy: { codeJournal: 'desc' },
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
          const brutVal = Math.round(Number(asset.acquisitionValue || 0));
          const amortVal = Math.round(cumulated);
          const vncVal = Math.max(0, brutVal - amortVal);
          const prixCession = Math.round(Number(dto.disposalAmount || 0));

          const assetAcc = await findAcc([asset.assetAccount || '244', '24', '23', '21', '2']);
          const amortAcc = await findAcc([asset.amortAccount || '284', '28']);
          const vncAcc = await findAcc(['812', '811', '81']);
          const creanceCessAcc = await findAcc(['485', '411', '521']);
          const prodCessAcc = await findAcc(['822', '821', '82']);

          const lignesData: any[] = [];
          let ordre = 1;
          if (assetAcc && brutVal > 0) {
            if (amortAcc && amortVal > 0) {
              lignesData.push({
                ordre: ordre++,
                compteId: amortAcc.id,
                libelleLigne: `Reprise amort. cumulés — ${asset.code} ${asset.name}`,
                montantDebit: amortVal,
                montantCredit: 0,
              });
            }
            if (vncAcc && vncVal > 0) {
              lignesData.push({
                ordre: ordre++,
                compteId: vncAcc.id,
                libelleLigne: `VNC sortie immobilisation — ${asset.code} ${asset.name}`,
                montantDebit: vncVal,
                montantCredit: 0,
              });
            }
            if ((amortAcc && amortVal > 0) || (vncAcc && vncVal > 0)) {
              const debitSortie = (amortAcc ? amortVal : 0) + (vncAcc ? vncVal : 0);
              lignesData.push({
                ordre: ordre++,
                compteId: assetAcc.id,
                libelleLigne: `Sortie immobilisation brut — ${asset.code} ${asset.name}`,
                montantDebit: 0,
                montantCredit: debitSortie,
              });
            }
          }
          if (prixCession > 0 && creanceCessAcc && prodCessAcc) {
            lignesData.push({
              ordre: ordre++,
              compteId: creanceCessAcc.id,
              libelleLigne: `Créance cession immobilisation — ${asset.code} ${asset.name}`,
              montantDebit: prixCession,
              montantCredit: 0,
            });
            lignesData.push({
              ordre: ordre++,
              compteId: prodCessAcc.id,
              libelleLigne: `Produit de cession — ${asset.code} ${asset.name}`,
              montantDebit: 0,
              montantCredit: prixCession,
            });
          }

          if (lignesData.length >= 2) {
            const entry = await (this.prisma as any).comptaEcriture.create({
              data: {
                tenantId,
                exerciceId: exercice.id,
                periodeId: periode.id,
                journalId: journal.id,
                dateEcriture: dispDate,
                refPiece: `CESS-${asset.code}`,
                datePiece: dispDate,
                libelle: `Sortie / Cession immobilisation ${asset.code} — ${asset.name}`,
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
    } catch (err: any) {
      this.logger.warn(`Écriture cession immobilisation ignorée : ${err?.message || err}`);
    }

    return {
      success: true,
      asset: updated,
      vnc,
      plusOuMoinsValue,
      accountingEntryId,
      message: `Immobilisation « ${asset.name} » sortie de l'actif (${plusOuMoinsValue >= 0 ? 'Plus-value' : 'Moins-value'} : ${plusOuMoinsValue.toLocaleString('fr-FR')} FCFA)${accountingEntryId ? ' — écriture SYSCOHADA (Note 3D) générée.' : '.'}`,
    };
  }
}
