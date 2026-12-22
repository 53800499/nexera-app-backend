import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RestitutionsService } from '../restitutions/restitutions.service';
import { AuditService } from './audit.service';
import {
  computeBilanSN,
  computeDureeMois,
  computeNotesSN,
  computeResultatSN,
  computeSMT,
  computeTftSN,
  EntiteMetadata,
  ExtraNotesData,
  formatExerciceClos,
} from './etats-financiers-calculator';
import { EtatsFinanciersExcelBuilder } from './etats-financiers-excel.builder';
import { BalanceAccountItem } from './syscohada-mapping';

@Injectable()
export class EtatsFinanciersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly restitutionsService: RestitutionsService,
    private readonly auditService: AuditService,
  ) {}

  private toBalanceItems(lignes: any[]): BalanceAccountItem[] {
    return (lignes || []).map((l: any) => ({
      compteId: l.compteId || l.id || '',
      numero: String(l.numero || l.numeroCompte || ''),
      intitule: String(l.intitule || l.libelle || ''),
      classe: Number(l.classe || String(l.numero || '0').charAt(0) || 0),
      totalDebit: Number(l.soldeFinalDebit ?? l.totalDebit ?? 0),
      totalCredit: Number(l.soldeFinalCredit ?? l.totalCredit ?? 0),
      soldeDebiteur: Number(l.soldeFinalDebit || 0),
      soldeCrediteur: Number(l.soldeFinalCredit || 0),
    }));
  }

  private async collectExtraNotesData(
    tenantId: string,
    exercice: any,
    taxContribuable?: any,
    tenantSettings?: any,
  ): Promise<ExtraNotesData> {
    const exerciceId = exercice.id;
    const dateCloture = exercice?.dateFin ? new Date(exercice.dateFin) : new Date();
    const [
      invoices,
      stockLevels,
      lastInventory,
      lastReleve,
      employes,
      bulletins,
      tresoLines,
      supplierLines,
      purchaseInvoices,
      fixedAssets,
    ] = await Promise.all([
      (this.prisma as any).invoice
        .findMany({
          where: { tenantId, status: { in: ['issued', 'sent', 'partial', 'overdue'] } },
          include: { client: { select: { companyName: true, tradeName: true } } },
          take: 50,
          orderBy: { issueDate: 'desc' },
        })
        .catch(() => []),
      (this.prisma as any).stockLevel
        .findMany({
          where: { tenantId, qtyOnHand: { gt: 0 } },
          include: {
            stockItem: {
              select: {
                currentCmup: true,
                commercialItem: { select: { reference: true, name: true, priceHt: true } },
              },
            },
          },
          take: 40,
        })
        .catch(() => []),
      (this.prisma as any).inventorySession
        .findFirst({
          where: { tenantId, status: { in: ['validated', 'closed'] } },
          orderBy: { validatedAt: 'desc' },
          select: {
            number: true,
            validatedAt: true,
            closedAt: true,
            warehouse: { select: { name: true } },
            _count: { select: { lines: true } },
          },
        })
        .catch(() => null),
      (this.prisma as any).comptaReleveBancaire
        .findFirst({
          where: { tenantId },
          orderBy: { dateFin: 'desc' },
          select: {
            dateFin: true,
            journal: { select: { codeJournal: true, libelle: true } },
            _count: { select: { lignes: true } },
          },
        })
        .catch(() => null),
      (this.prisma as any).rhEmploye
        .findMany({
          where: { tenantId, isDeleted: false, statutEmploi: { not: 'SORTI' } },
          select: {
            id: true,
            sexe: true,
            nationaliteIso2: true,
            contrats: {
              where: { statut: 'ACTIF' },
              orderBy: { dateDebut: 'desc' },
              take: 1,
              select: {
                typeContrat: true,
                salaireBaseMensuel: true,
                categorieProfessionnelle: { select: { code: true, libelle: true } },
                poste: { select: { intitule: true } },
              },
            },
          },
        })
        .catch(() => []),
      (this.prisma as any).rhBulletinPaie
        .findMany({
          where: {
            tenantId,
            ...(exercice?.dateDebut && exercice?.dateFin
              ? {
                  dateDebutPeriode: { gte: new Date(exercice.dateDebut) },
                  dateFinPeriode: { lte: new Date(exercice.dateFin) },
                }
              : {}),
          },
          select: { employeId: true, totalSalaireBrut: true },
        })
        .catch(() => []),
      (this.prisma as any).comptaEcritureLigne
        .findMany({
          where: {
            ecriture: { tenantId, exerciceId, statut: 'VALIDEE' },
            compte: { numeroCompte: { startsWith: '5' } },
          },
          include: {
            ecriture: { select: { dateEcriture: true, libelle: true } },
            compte: { select: { numeroCompte: true } },
          },
          orderBy: { ecriture: { dateEcriture: 'asc' } },
          take: 25,
        })
        .catch(() => []),
      (this.prisma as any).comptaEcritureLigne
        .findMany({
          where: {
            ecriture: { tenantId, exerciceId, statut: 'VALIDEE' },
            compte: { numeroCompte: { startsWith: '40' } },
            montantCredit: { gt: 0 },
            lettrageId: null,
          },
          include: {
            ecriture: { select: { dateEcriture: true, numeroPiece: true, libelle: true } },
            compteAuxiliaire: { select: { libelle: true } },
          },
          orderBy: { ecriture: { dateEcriture: 'desc' } },
          take: 20,
        })
        .catch(() => []),
      (this.prisma as any).purchaseInvoice
        ?.findMany({
          where: { tenantId, status: { in: ['VALIDATED', 'PARTIALLY_PAID'] } },
          include: { supplier: { select: { name: true } } },
          orderBy: { dueDate: 'asc' },
          take: 50,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).fixedAsset
        ?.findMany({
          where: { tenantId },
          include: { depreciations: true },
          take: 200,
        })
        .catch(() => []) ?? [],
    ]);

    let unAnAuPlus = 0;
    let unADeuxAns = 0;
    let plusDeDeuxAns = 0;
    const msParJour = 1000 * 60 * 60 * 24;

    const creancesClients = (invoices || []).map((inv: any) => {
      const montant = Number(inv.amountDue > 0 ? inv.amountDue : inv.totalTtc || 0);
      const due = inv.dueDate ? new Date(inv.dueDate) : inv.issueDate ? new Date(inv.issueDate) : dateCloture;
      const diffJours = Math.abs((due.getTime() - dateCloture.getTime()) / msParJour);
      if (diffJours <= 365) unAnAuPlus += montant;
      else if (diffJours <= 730) unADeuxAns += montant;
      else plusDeDeuxAns += montant;

      return {
        date: inv.issueDate ? new Date(inv.issueDate).toISOString().slice(0, 10) : '',
        numero: inv.number || inv.id?.slice(0, 8) || '',
        client: inv.client?.companyName || inv.client?.tradeName || 'Client',
        montant: Math.round(montant * 100) / 100,
        datePaiement: inv.dueDate ? new Date(inv.dueDate).toISOString().slice(0, 10) : undefined,
      };
    });

    let fournUnAn = 0;
    let fournUnADeux = 0;
    let fournPlusDeux = 0;
    const dettesFromAchats = (purchaseInvoices || [])
      .map((pinv: any) => {
        const restant = Math.max(0, Number(pinv.netAPayer || 0) - Number(pinv.amountPaid || 0));
        if (restant <= 0) return null;
        const due = pinv.dueDate ? new Date(pinv.dueDate) : dateCloture;
        const diffJours = Math.abs((due.getTime() - dateCloture.getTime()) / msParJour);
        if (diffJours <= 365) fournUnAn += restant;
        else if (diffJours <= 730) fournUnADeux += restant;
        else fournPlusDeux += restant;
        return {
          date: pinv.issueDate ? new Date(pinv.issueDate).toISOString().slice(0, 10) : '',
          numero: pinv.internalNumber || pinv.supplierInvoiceRef || '',
          fournisseur: pinv.supplier?.name || 'Fournisseur',
          montant: Math.round(restant * 100) / 100,
          datePaiement: pinv.dueDate ? new Date(pinv.dueDate).toISOString().slice(0, 10) : undefined,
        };
      })
      .filter(Boolean);

    const dettesFournisseurs =
      dettesFromAchats.length > 0
        ? dettesFromAchats
        : (supplierLines || []).map((l: any) => ({
            date: l.ecriture?.dateEcriture ? new Date(l.ecriture.dateEcriture).toISOString().slice(0, 10) : '',
            numero: l.ecriture?.numeroPiece || l.id?.slice(0, 8) || '',
            fournisseur: l.compteAuxiliaire?.libelle || l.libelleLigne || l.ecriture?.libelle || 'Fournisseur',
            montant: Number(l.montantCredit || 0),
          }));

    const anneeEx = dateCloture.getFullYear();
    let totalBrutImmo = 0;
    let totalDotationsEx = 0;
    let nbCessionsEx = 0;
    let plusMoinsValuesEx = 0;
    for (const fa of fixedAssets || []) {
      if (fa.status === 'ACTIVE') {
        totalBrutImmo += Number(fa.acquisitionValue || 0);
      }
      const depEx = (fa.depreciations || []).find((d: any) => Number(d.fiscalYear) === anneeEx);
      if (depEx) totalDotationsEx += Number(depEx.annualAmount || 0);
      if (fa.disposalDate && new Date(fa.disposalDate).getFullYear() === anneeEx) {
        nbCessionsEx++;
        const cumPosted = (fa.depreciations || [])
          .filter((d: any) => d.status === 'POSTED')
          .reduce((s: number, d: any) => s + Number(d.annualAmount || 0), 0);
        const vnc = Math.max(0, Number(fa.acquisitionValue || 0) - cumPosted);
        plusMoinsValuesEx += Number(fa.disposalAmount || 0) - vnc;
      }
    }

    const stockItems = (stockLevels || []).slice(0, 20).map((s: any) => {
      const q = Number(s.qtyOnHand || 0);
      const pu = Number(
        s.unitValue || s.stockItem?.currentCmup || s.stockItem?.commercialItem?.priceHt || 0,
      );
      const montant = Number(s.totalValue || q * pu);
      return {
        reference: s.stockItem?.commercialItem?.reference || '-',
        designation: s.stockItem?.commercialItem?.name || 'Article',
        quantite: q,
        prixUnitaire: Math.round(pu * 100) / 100,
        montant: Math.round(montant * 100) / 100,
      };
    });

    const bulletinsByEmploye = new Map<string, number>();
    for (const b of bulletins || []) {
      bulletinsByEmploye.set(
        b.employeId,
        (bulletinsByEmploye.get(b.employeId) || 0) + Number(b.totalSalaireBrut || 0),
      );
    }

    const emptyCat = () => ({
      natH: 0, natF: 0, ohH: 0, ohF: 0, horsH: 0, horsF: 0, totEff: 0,
      msNatH: 0, msNatF: 0, msOhH: 0, msOhF: 0, msHorsH: 0, msHorsF: 0, totMs: 0,
    });
    const parCategorie = {
      YA: emptyCat(),
      YB: emptyCat(),
      YC: emptyCat(),
      YD: emptyCat(),
      YF: emptyCat(),
      YG: emptyCat(),
    };

    const ohadaCountries = new Set([
      'BJ', 'BF', 'CM', 'CF', 'KM', 'CG', 'CD', 'CI', 'GA', 'GN', 'GQ', 'GW', 'ML', 'NE', 'SN', 'TD', 'TG',
    ]);
    const paysBase = String(taxContribuable?.paysCode || 'BJ').toUpperCase();

    const addToBucket = (
      bucket: ReturnType<typeof emptyCat>,
      zone: 'NAT' | 'OH' | 'HORS',
      isF: boolean,
      salaire: number,
    ) => {
      bucket.totEff += 1;
      bucket.totMs = Math.round((bucket.totMs + salaire) * 100) / 100;
      if (zone === 'NAT') {
        if (isF) { bucket.natF += 1; bucket.msNatF += salaire; }
        else { bucket.natH += 1; bucket.msNatH += salaire; }
      } else if (zone === 'OH') {
        if (isF) { bucket.ohF += 1; bucket.msOhF += salaire; }
        else { bucket.ohH += 1; bucket.msOhH += salaire; }
      } else {
        if (isF) { bucket.horsF += 1; bucket.msHorsF += salaire; }
        else { bucket.horsH += 1; bucket.msHorsH += salaire; }
      }
    };

    let nationauxH = 0;
    let nationauxF = 0;
    let ohadaH = 0;
    let ohadaF = 0;
    let horsOhadaH = 0;
    let horsOhadaF = 0;
    let masseSalarialeAnnuelle = 0;

    for (const emp of employes || []) {
      const isF = String(emp.sexe || '').toUpperCase().startsWith('F');
      const nat = String(emp.nationaliteIso2 || paysBase).toUpperCase();
      const zone: 'NAT' | 'OH' | 'HORS' =
        nat === paysBase ? 'NAT' : ohadaCountries.has(nat) ? 'OH' : 'HORS';

      if (zone === 'NAT') { if (isF) nationauxF++; else nationauxH++; }
      else if (zone === 'OH') { if (isF) ohadaF++; else ohadaH++; }
      else { if (isF) horsOhadaF++; else horsOhadaH++; }

      const contrat = emp.contrats?.[0];
      const salaire =
        bulletinsByEmploye.get(emp.id) ??
        Number(contrat?.salaireBaseMensuel || 0) * 12;
      masseSalarialeAnnuelle += salaire;

      const catText = `${contrat?.categorieProfessionnelle?.code || ''} ${contrat?.categorieProfessionnelle?.libelle || ''} ${contrat?.poste?.intitule || ''}`.toUpperCase();
      let catKey: 'YA' | 'YB' | 'YC' | 'YD' = 'YD';
      if (catText.includes('DIR') || catText.includes('CADRE SUP') || catText.includes('INGENIEUR') || catText.includes('CAT_A')) {
        catKey = 'YA';
      } else if (catText.includes('CADRE') || catText.includes('TECH') || catText.includes('MAITRISE') || catText.includes('CAT_B')) {
        catKey = 'YB';
      } else if (catText.includes('OUVRIER') || catText.includes('AGENT') || catText.includes('QUALIF') || catText.includes('CAT_C')) {
        catKey = 'YC';
      }
      addToBucket(parCategorie[catKey], zone, isF, salaire);

      const isPermanent = !contrat || contrat.typeContrat === 'CDI';
      addToBucket(parCategorie[isPermanent ? 'YF' : 'YG'], zone, isF, salaire);
    }

    const tresorerieJournalLines = (tresoLines || []).map((l: any) => {
      const deb = Number(l.montantDebit || 0);
      const cred = Number(l.montantCredit || 0);
      const lib = String(l.libelleLigne || l.ecriture?.libelle || 'Mouvement trésorerie');
      let ventilation = 'AUTRES';
      if (lib.toLowerCase().includes('vente') || lib.toLowerCase().includes('client')) ventilation = 'VENTES';
      else if (lib.toLowerCase().includes('achat') || lib.toLowerCase().includes('fournisseur')) ventilation = 'ACHATS';
      else if (lib.toLowerCase().includes('loyer')) ventilation = 'LOYERS';
      else if (lib.toLowerCase().includes('salaire') || lib.toLowerCase().includes('paie')) ventilation = 'SALAIRES';
      else if (lib.toLowerCase().includes('impot') || lib.toLowerCase().includes('tva')) ventilation = 'IMPOTS';
      return {
        date: l.ecriture?.dateEcriture ? new Date(l.ecriture.dateEcriture).toISOString().slice(0, 10) : '',
        libelle: lib,
        recette: deb,
        depense: cred,
        ventilation,
      };
    });

    const invDate = lastInventory?.validatedAt || lastInventory?.closedAt;
    return {
      creancesClients,
      dettesFournisseurs,
      stockItems,
      tresorerieJournalLines,
      inventaireStock: lastInventory && invDate
        ? {
            dateInventaire: new Date(invDate).toISOString().slice(0, 10),
            numeroSession: lastInventory.number,
            entrepot: lastInventory.warehouse?.name,
            nbLignes: lastInventory._count?.lines || 0,
          }
        : undefined,
      rapprochementBancaire: lastReleve?.dateFin
        ? {
            dateDernierReleve: new Date(lastReleve.dateFin).toISOString().slice(0, 10),
            journalLibelle: lastReleve.journal?.libelle || lastReleve.journal?.codeJournal,
            nbLignesRapprochees: lastReleve._count?.lignes || 0,
          }
        : undefined,
      echeancesClients:
        creancesClients.length > 0
          ? {
              unAnAuPlus: Math.round(unAnAuPlus * 100) / 100,
              unADeuxAns: Math.round(unADeuxAns * 100) / 100,
              plusDeDeuxAns: Math.round(plusDeDeuxAns * 100) / 100,
            }
          : undefined,
      echeancesFournisseurs:
        dettesFromAchats.length > 0
          ? {
              unAnAuPlus: Math.round(fournUnAn * 100) / 100,
              unADeuxAns: Math.round(fournUnADeux * 100) / 100,
              plusDeDeuxAns: Math.round(fournPlusDeux * 100) / 100,
            }
          : undefined,
      immobilisationsDetail:
        (fixedAssets || []).length > 0
          ? {
              totalBrut: Math.round(totalBrutImmo),
              totalDotationsExercice: Math.round(totalDotationsEx),
              nbActifs: (fixedAssets || []).filter((f: any) => f.status === 'ACTIVE').length,
              nbCessions: nbCessionsEx,
              plusMoinsValues: Math.round(plusMoinsValuesEx),
            }
          : undefined,
      infosFiscales: {
        secteurActivite: taxContribuable?.secteurActivite || undefined,
        regimeCode: taxContribuable?.regimeImposition?.code || undefined,
        regimeLibelle: taxContribuable?.regimeImposition?.libelle || undefined,
        centreImpots: taxContribuable?.centreImpotsRattachement || undefined,
        capitalDeclare: tenantSettings?.shareCapital || undefined,
      },
      rhStats: {
        totalEmployes: (employes || []).length,
        nationauxH,
        nationauxF,
        ohadaH,
        ohadaF,
        horsOhadaH,
        horsOhadaF,
        masseSalarialeAnnuelle: Math.round(masseSalarialeAnnuelle * 100) / 100,
        parCategorie,
      },
    };
  }

  private async computeFinancialStatementsData(
    tenantId: string,
    exerciceId: string,
    options: {
      systemeRetenu?: 'SN' | 'SMT';
      typeEdition?: 'PROVISOIRE' | 'DEFINITIF' | 'DEFINITIVE';
    } = {},
  ) {
    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
    });

    if (!exercice) {
      throw new NotFoundException('Exercice comptable introuvable.');
    }

    const rawEdition = options.typeEdition || 'PROVISOIRE';
    const isDefinitif = rawEdition === 'DEFINITIF' || rawEdition === 'DEFINITIVE';
    const typeEditionPrisma = isDefinitif ? 'DEFINITIVE' : 'PROVISOIRE';
    if (isDefinitif && exercice.statut === 'OUVERT') {
      throw new ForbiddenException(
        'Règle EF-067 : Les états financiers définitifs ne peuvent être générés que sur un exercice au statut CLÔTURÉ ou ARCHIVÉ.',
      );
    }

    // Rechercher jusqu'aux 4 exercices antérieurs (N-1 à N-4 pour comparatif et Note 31)
    const exercicesAnterieurs = await (this.prisma as any).comptaExercice
      .findMany({
        where: {
          tenantId,
          id: { not: exerciceId },
          dateFin: { lt: exercice.dateDebut },
        },
        orderBy: { dateFin: 'desc' },
        take: 4,
      })
      .catch(() => []);

    const exerciceN1 = exercicesAnterieurs[0] || null;
    const olderExercices = exercicesAnterieurs.slice(1, 4); // N-2, N-3, N-4

    const [balanceN, balanceN1, olderBalances, tenant, tenantSettings, taxContribuable, seuils] =
      await Promise.all([
        this.restitutionsService.getBalanceGenerale(tenantId, { exerciceId }),
        exerciceN1
          ? this.restitutionsService.getBalanceGenerale(tenantId, { exerciceId: exerciceN1.id }).catch(() => ({ lignes: [] }))
          : Promise.resolve({ lignes: [] }),
        Promise.all(
          olderExercices.map((ex: any) =>
            this.restitutionsService
              .getBalanceGenerale(tenantId, { exerciceId: ex.id })
              .then((bal) => ({ ex, bal }))
              .catch(() => ({ ex, bal: { lignes: [] } })),
          ),
        ),
        (this.prisma as any).tenant.findUnique({ where: { id: tenantId } }).catch(() => null),
        (this.prisma as any).tenantSettings.findUnique({ where: { tenantId } }).catch(() => null),
        (this.prisma as any).taxContribuable
          .findFirst({
            where: { tenantId, isDeleted: false },
            include: { regimeImposition: { select: { code: true, libelle: true, obligationComptable: true } } },
          })
          .catch(() => null),
        (this.prisma as any).comptaSeuilSystemeComptable.findFirst({ orderBy: { dateDebutValidite: 'desc' } }).catch(() => null),
      ]);

    const extras = await this.collectExtraNotesData(tenantId, exercice, taxContribuable, tenantSettings);

    // Historique N-2 à N-4 pour la Note 31
    extras.historiqueExercices = (olderBalances || []).map(({ ex, bal }: any) => {
      const items = this.toBalanceItems(bal?.lignes || []);
      const resOld = computeResultatSN(items, []);
      const sumPfx = (prefixes: string[], creditMinusDebit = true) =>
        items
          .filter((a) => prefixes.some((p) => a.numero.startsWith(p)))
          .reduce(
            (s, a) =>
              s + (creditMinusDebit ? a.totalCredit - a.totalDebit : a.totalDebit - a.totalCredit),
            0,
          );
      return {
        annee: ex.dateFin ? new Date(ex.dateFin).getFullYear() : 0,
        capital: Math.round(sumPfx(['101', '102', '103', '104'], true) * 100) / 100,
        chiffreAffaires: resOld.mapN.XB || 0,
        rao: resOld.mapN.XG || 0,
        participation: Math.abs(resOld.mapN.RQ || 0),
        impot: Math.abs(resOld.mapN.RS || 0),
        resultatNet: resOld.mapN.XI || 0,
        masseSalariale: Math.round(sumPfx(['661', '662', '663'], false) * 100) / 100,
        avantagesSociaux: Math.round(sumPfx(['664', '668'], false) * 100) / 100,
      };
    });

    const balItemsN = this.toBalanceItems(balanceN?.lignes || []);
    const balItemsN1 = this.toBalanceItems((balanceN1 as any)?.lignes || []);

    const anneeN = exercice.annee ?? (exercice.dateFin ? new Date(exercice.dateFin).getFullYear() : new Date().getFullYear());
    const anneeN1 = exerciceN1?.annee ?? anneeN - 1;
    const entite: EntiteMetadata = {
      nom: tenantSettings?.legalName || tenantSettings?.tradeName || tenant?.name || 'Entreprise',
      ifu: taxContribuable?.identifiantFiscalUnique || tenantSettings?.vatNumber || '',
      rccm: tenantSettings?.registrationNumber || tenantSettings?.siret || '',
      adresse: tenantSettings?.companyAddress ? JSON.stringify(tenantSettings.companyAddress) : '',
      paysCode: taxContribuable?.paysCode || 'BJ',
      devise: tenantSettings?.primaryCurrency || 'XOF',
      exerciceClos: formatExerciceClos(exercice.dateFin, anneeN),
      anneeN,
      anneeN1,
      dureeMois: computeDureeMois(exercice.dateDebut, exercice.dateFin),
    };

    const resSn = computeResultatSN(balItemsN, balItemsN1);
    const caExercice = Math.round((resSn.mapN.XB || 0) * 100) / 100;
    const seuilSmt = seuils ? Number(seuils.seuilCaSmt) : 50000000;
    const systemeSuggere: 'SN' | 'SMT' = caExercice < seuilSmt ? 'SMT' : 'SN';
    const systemeRetenu: 'SN' | 'SMT' =
      options.systemeRetenu || (exercice.systemeComptable as 'SN' | 'SMT') || systemeSuggere;

    const templateBilan = await (this.prisma as any).comptaFinancialStatementTemplate
      .findFirst({
        where: { systemeComptable: systemeRetenu, typeEtat: 'BILAN' },
        include: { lignes: { orderBy: { ordreAffichage: 'asc' } } },
        orderBy: { dateDebutValidite: 'desc' },
      })
      .catch(() => null);

    const bilanSn = computeBilanSN(balItemsN, balItemsN1, resSn.mapN.XI || 0, resSn.mapN1.XI || 0);
    const tftSn = computeTftSN(bilanSn.mapN, bilanSn.mapN1, resSn.mapN, resSn.mapN1, balItemsN, balItemsN1);
    const notesSn = computeNotesSN(
      entite,
      balItemsN,
      balItemsN1,
      bilanSn.mapN,
      bilanSn.mapN1,
      resSn.mapN,
      resSn.mapN1,
      { ...tftSn.mapN, FA_N1: tftSn.mapN1.FA || 0 },
      extras,
    );

    const smt = computeSMT(entite, balItemsN, balItemsN1, extras);

    const totalActif = systemeRetenu === 'SMT' ? smt.smtData.bilan.totalActifN : bilanSn.mapN.BZ?.net || 0;
    const totalPassif = systemeRetenu === 'SMT' ? smt.smtData.bilan.totalPassifN : bilanSn.mapN.DZ?.net || 0;
    const bilanEquilibre = Math.abs(totalActif - totalPassif) < 1.0;

    if (isDefinitif && !bilanEquilibre) {
      throw new BadRequestException(
        `Règle EF-066 : Déséquilibre du bilan détecté ! Total Actif (${totalActif}) != Total Passif (${totalPassif}).`,
      );
    }

    return {
      exercice,
      exerciceN1Id: exerciceN1?.id || null,
      hasExerciceN1: Boolean(exerciceN1),
      anneeN,
      anneeN1,
      entite,
      caExercice,
      seuilSmt,
      systemeSuggere,
      systemeRetenu,
      typeEditionPrisma,
      seuils,
      templateBilan,
      bilanSn,
      resSn,
      tftSn,
      notesSn,
      smt,
      totalActif,
      totalPassif,
      bilanEquilibre,
    };
  }

  /**
   * UC-17 : Générer les états financiers annuels (Système Normal 55 feuilles / SMT 9 feuilles)
   * Conformité SYSCOHADA Révisé (Bilan, Compte de Résultat, TFT, Notes Annexes 1..36).
   */
  async genererEtatsFinanciers(
    tenantId: string,
    exerciceId: string,
    options: {
      systemeRetenu?: 'SN' | 'SMT';
      typeEdition?: 'PROVISOIRE' | 'DEFINITIF';
    },
    userId: string,
  ) {
    const data = await this.computeFinancialStatementsData(tenantId, exerciceId, options);
    const {
      exercice,
      anneeN,
      anneeN1,
      hasExerciceN1,
      entite,
      caExercice,
      seuilSmt,
      systemeSuggere,
      systemeRetenu,
      typeEditionPrisma,
      seuils,
      templateBilan,
      bilanSn,
      resSn,
      tftSn,
      notesSn,
      smt,
      totalActif,
      totalPassif,
      bilanEquilibre,
    } = data;

    // Enregistrer la configuration retenue (EF-061)
    await (this.prisma as any).comptaFinancialStatementConfig
      .upsert({
        where: { tenantId_exerciceId: { tenantId, exerciceId } },
        update: {
          caReference: caExercice,
          seuilAppliqueId: seuils?.id || null,
          systemeRetenu,
          forceManuellement: systemeRetenu !== systemeSuggere,
        },
        create: {
          tenantId,
          exerciceId,
          caReference: caExercice,
          seuilAppliqueId: seuils?.id || null,
          systemeRetenu,
          forceManuellement: systemeRetenu !== systemeSuggere,
        },
      })
      .catch(() => {});

    const activeNotes = systemeRetenu === 'SMT' ? smt.notesAnnexes : notesSn.notesAnnexes;
    const activeListeNotes = systemeRetenu === 'SMT' ? smt.listeNotes : notesSn.listeNotes;

    // Sauvegarder une nouvelle édition dans compta_etat_financier_genere (EF-065 : jamais écrasée)
    const etatGenere = await (this.prisma as any).comptaEtatFinancierGenere.create({
      data: {
        tenantId,
        exerciceId,
        systemeComptable: systemeRetenu,
        typeEdition: typeEditionPrisma,
        totalActif,
        totalPassif,
        generePar: userId,
        notesAnnexes: {
          create: activeNotes.map((n) => ({
            numeroNote: n.numeroNote.slice(0, 10),
            libelleNote: n.libelleNote.slice(0, 255),
            contenuJson: n.contenuJson,
          })),
        },
      },
      include: { notesAnnexes: true },
    });

    const resultatNet =
      systemeRetenu === 'SMT' ? smt.smtData.resultat.resultatExerciceN : resSn.mapN.XI || 0;

    await this.auditService
      .tracer(tenantId, 'ETATS_FINANCIERS', 'GENERATION_ETATS_FINANCIERS', userId || 'SYSTEM', {
        entiteType: 'ComptaEtatFinancierGenere',
        entiteId: etatGenere.id,
        detailsJson: { systemeRetenu, typeEdition: typeEditionPrisma, totalActif, totalPassif, resultatNet },
      })
      .catch(() => {});

    const produitsExploitation = Math.round(
      ((resSn.mapN.TA || 0) +
        (resSn.mapN.TB || 0) +
        (resSn.mapN.TC || 0) +
        (resSn.mapN.TD || 0) +
        (resSn.mapN.TE || 0) +
        (resSn.mapN.TF || 0) +
        (resSn.mapN.TG || 0) +
        (resSn.mapN.TH || 0) +
        (resSn.mapN.TI || 0) +
        (resSn.mapN.TJ || 0)) *
        100,
    ) / 100;
    const chargesExploitation = Math.round(
      Math.abs(
        (resSn.mapN.RA || 0) +
          (resSn.mapN.RB || 0) +
          (resSn.mapN.RC || 0) +
          (resSn.mapN.RD || 0) +
          (resSn.mapN.RE || 0) +
          (resSn.mapN.RF || 0) +
          (resSn.mapN.RG || 0) +
          (resSn.mapN.RH || 0) +
          (resSn.mapN.RI || 0) +
          (resSn.mapN.RJ || 0) +
          (resSn.mapN.RK || 0) +
          (resSn.mapN.RL || 0),
      ) * 100,
    ) / 100;

    return {
      id: etatGenere.id,
      exerciceId,
      annee: anneeN,
      anneeN1,
      hasExerciceN1,
      systemeComptable: systemeRetenu,
      systemeSuggere,
      caExercice,
      seuilSmt,
      typeEdition: typeEditionPrisma,
      genereLe: etatGenere.genereLe,
      entite,
      modeleOfficielConfigure: Boolean(templateBilan),
      feuillesOfficielCount: systemeRetenu === 'SMT' ? 9 : 55,
      bilan: {
        actif: {
          actifImmobilise: bilanSn.mapN.AZ?.net || 0,
          actifCirculant: bilanSn.mapN.BK?.net || 0,
          tresorerieActif: bilanSn.mapN.BT?.net || 0,
          ecartsConversionActif: bilanSn.mapN.BU?.net || 0,
          totalActif,
        },
        passif: {
          capitauxPropres: bilanSn.mapN.CP?.net || 0,
          dettesFinancieres: bilanSn.mapN.DD?.net || 0,
          passifCirculant: bilanSn.mapN.DP?.net || 0,
          tresoreriePassif: bilanSn.mapN.DT?.net || 0,
          ecartsConversionPassif: bilanSn.mapN.DV?.net || 0,
          totalPassif,
        },
        equilibre: bilanEquilibre,
        ecart: Math.round(Math.abs(totalActif - totalPassif) * 100) / 100,
      },
      postesBilan: bilanSn.postes,
      compteResultat: {
        margeCommerciale: resSn.mapN.XA || 0,
        chiffreAffaires: resSn.mapN.XB || 0,
        valeurAjoutee: resSn.mapN.XC || 0,
        ebe: resSn.mapN.XD || 0,
        produitsExploitation,
        chargesExploitation,
        resultatExploitation: resSn.mapN.XE || 0,
        produitsFinanciers: Math.round(((resSn.mapN.TK || 0) + (resSn.mapN.TL || 0) + (resSn.mapN.TM || 0)) * 100) / 100,
        chargesFinancieres: Math.round(Math.abs((resSn.mapN.RM || 0) + (resSn.mapN.RN || 0)) * 100) / 100,
        resultatFinancier: resSn.mapN.XF || 0,
        resultatActivitesOrdinaires: resSn.mapN.XG || 0,
        produitsHao: Math.round(((resSn.mapN.TN || 0) + (resSn.mapN.TO || 0)) * 100) / 100,
        chargesHao: Math.round(Math.abs((resSn.mapN.RO || 0) + (resSn.mapN.RP || 0)) * 100) / 100,
        resultatHao: resSn.mapN.XH || 0,
        impotSurResultat: Math.abs(resSn.mapN.RS || 0),
        resultatNet,
      },
      postesResultat: resSn.postes,
      fluxTresorerie: {
        cafg: tftSn.mapN.FA || 0,
        variationBfr: tftSn.mapN.BFR || 0,
        fluxOperationnels: tftSn.mapN.ZB || 0,
        fluxInvestissement: tftSn.mapN.ZC || 0,
        fluxFinancement: tftSn.mapN.ZF || 0,
        tresorerieNetteDebut: tftSn.mapN.ZA || 0,
        variationTresorerie: tftSn.mapN.ZG || 0,
        tresorerieNetteFin: tftSn.mapN.ZH || 0,
      },
      postesTft: tftSn.postes,
      listeNotes: activeListeNotes,
      notesAnnexes: etatGenere.notesAnnexes,
      smtData: smt.smtData,
    };
  }

  /**
   * Exporter le classeur officiel SYSCOHADA (.xlsx) :
   * - Système Normal (SN) : 55 feuilles avec conservation intégrale des styles et mises en forme
   * - Système Minimal de Trésorerie (SMT) : 9 feuilles officielles
   */
  async exporterEtatsFinanciersExcel(
    tenantId: string,
    exerciceId: string,
    options: {
      systemeRetenu?: 'SN' | 'SMT';
      masquerRubriquesNulles?: boolean;
    } = {},
  ): Promise<{ buffer: Buffer; fileName: string; systemeRetenu: 'SN' | 'SMT'; annee: number }> {
    const data = await this.computeFinancialStatementsData(tenantId, exerciceId, {
      systemeRetenu: options.systemeRetenu,
      typeEdition: 'PROVISOIRE',
    });

    const buffer =
      data.systemeRetenu === 'SMT'
        ? await EtatsFinanciersExcelBuilder.buildSMTWorkbook({
            entite: data.entite,
            smtData: data.smt.smtData,
            listeNotes: data.smt.listeNotes,
            masquerRubriquesNulles: options.masquerRubriquesNulles,
          })
        : await EtatsFinanciersExcelBuilder.buildSNWorkbook({
            entite: data.entite,
            postesBilan: data.bilanSn.postes,
            postesResultat: data.resSn.postes,
            fluxTresorerie: data.tftSn.postes,
            listeNotes: data.notesSn.listeNotes,
            notesAnnexes: data.notesSn.notesAnnexes,
            masquerRubriquesNulles: options.masquerRubriquesNulles,
          });

    const fileName = `Etats_Financiers_${data.systemeRetenu}_SYSCOHADA_${data.anneeN}.xlsx`;
    return { buffer, fileName, systemeRetenu: data.systemeRetenu, annee: data.anneeN };
  }

  async getHistoriqueEtatsFinanciers(tenantId: string, exerciceId?: string) {
    return (this.prisma as any).comptaEtatFinancierGenere.findMany({
      where: { tenantId, ...(exerciceId ? { exerciceId } : {}) },
      include: { exercice: true, notesAnnexes: true },
      orderBy: { genereLe: 'desc' },
    });
  }

  async listModelesOfficiels(paysCode = 'BJ') {
    const pays = await (this.prisma as any).comptaPays.findUnique({ where: { codeIso: paysCode } });
    if (!pays) return [];
    return (this.prisma as any).comptaFinancialStatementTemplate.findMany({
      where: { paysId: pays.id },
      include: { lignes: { orderBy: { ordreAffichage: 'asc' } } },
      orderBy: { dateDebutValidite: 'desc' },
    });
  }

  /**
   * UC-15 : Exposer le résultat net pour M7 (Fiscalité - IS)
   * Règle EF-057 : Uniquement si l'exercice est CLOTURE ou ARCHIVE.
   */
  async exposerResultatPourM7(tenantId: string, exerciceId: string, moduleDemandeur = 'M7') {
    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
    });

    if (!exercice) {
      throw new NotFoundException('Exercice introuvable.');
    }

    if (exercice.statut !== 'CLOTURE' && exercice.statut !== 'ARCHIVE') {
      throw new ForbiddenException(
        'Règle EF-057 : M7 ne peut consulter le résultat net que si l\'exercice est CLÔTURÉ ou ARCHIVÉ.',
      );
    }

    // Récupérer le résultat net de l'exercice clôturé (ou le calculer depuis le solde périodique / écritures validées)
    let resultatNet =
      exercice.resultatNet !== null && exercice.resultatNet !== undefined
        ? Number(exercice.resultatNet)
        : null;

    if (resultatNet === null) {
      const soldeResultat = await (this.prisma as any).comptaSoldePeriodique.findFirst({
        where: {
          tenantId,
          periode: { exerciceId },
          compte: { numeroCompte: { in: ['131', '139', '13'] } },
        },
        orderBy: { recalculeLe: 'desc' },
      });

      if (soldeResultat) {
        resultatNet = Number(soldeResultat.soldeCumule);
      } else {
        const lignes = await (this.prisma as any).comptaEcritureLigne.findMany({
          where: {
            ecriture: {
              tenantId,
              exerciceId,
              statut: 'VALIDEE',
            },
          },
          include: { compte: { select: { classe: true } } },
        });
        let totalCharges = 0;
        let totalProduits = 0;
        for (const l of lignes) {
          if (l.compte?.classe === 6) {
            totalCharges += Number(l.montantDebit || 0) - Number(l.montantCredit || 0);
          } else if (l.compte?.classe === 7) {
            totalProduits += Number(l.montantCredit || 0) - Number(l.montantDebit || 0);
          }
        }
        resultatNet = totalProduits - totalCharges;
      }
    }

    // Tracer la lecture externe (EF-057)
    await (this.prisma as any).comptaLectureResultatExterne.create({
      data: {
        exerciceId,
        moduleDemandeur,
        resultatNetLu: resultatNet,
      },
    });

    await (this.prisma as any).comptaJournalAudit.create({
      data: {
        tenantId,
        categorie: 'LECTURE_EXTERNE',
        action: 'LECTURE_RESULTAT_POUR_IS',
        entiteType: 'ComptaExercice',
        entiteId: exerciceId,
        detailsJson: { moduleDemandeur, resultatNet, annee: exercice.annee },
        acteurId: moduleDemandeur,
      },
    });

    return {
      exerciceId,
      annee: exercice.annee,
      statut: exercice.statut,
      resultatNet,
      dateCloture: exercice.dateCloture,
    };
  }

  /**
   * UC-16 : Recevoir l'écriture retour d'Impôt sur les Sociétés depuis M7
   * Règle EF-058 : Générée systématiquement au statut BROUILLON dans le journal OD.
   */
  async recevoirEcritureRetourIs(
    tenantId: string,
    dto: {
      exerciceId: string;
      montantIs: number;
      referenceCalculIsExterne: string;
    },
    userId?: string,
  ) {
    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: dto.exerciceId, tenantId },
    });

    if (!exercice) {
      throw new NotFoundException('Exercice introuvable.');
    }

    const journalOd = await (this.prisma as any).comptaJournal.findFirst({
      where: { tenantId, codeJournal: 'OD' },
    });
    if (!journalOd) {
      throw new BadRequestException('Journal OD introuvable.');
    }

    // Résoudre compte 695 (Impôt sur le résultat) et 444 (Dette IS)
    const compte695 = await (this.prisma as any).comptaCompte.findFirst({
      where: { tenantId, numeroCompte: { startsWith: '695' } },
    });
    const compte444 = await (this.prisma as any).comptaCompte.findFirst({
      where: { tenantId, numeroCompte: { startsWith: '444' } },
    });

    if (!compte695 || !compte444) {
      throw new BadRequestException('Comptes 695 ou 444 introuvables dans le plan comptable.');
    }

    // Trouver la dernière période de l'exercice
    const dernierePeriode = await (this.prisma as any).comptaPeriode.findFirst({
      where: { exerciceId: dto.exerciceId },
      orderBy: { anneeMois: 'desc' },
    });

    const anneeEx = new Date(exercice.dateDebut).getFullYear();

    const ecriture = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId,
        exerciceId: dto.exerciceId,
        periodeId: dernierePeriode?.id,
        journalId: journalOd.id,
        dateEcriture: new Date(`${anneeEx}-12-31`),
        libelle: `Constatation Impôt sur les Sociétés - Réf M7: ${dto.referenceCalculIsExterne}`,
        refPiece: dto.referenceCalculIsExterne,
        datePiece: new Date(),
        statut: 'BROUILLON', // EF-058 : toujours en brouillon
        origine: 'M7',
        saisiPar: userId || 'M7_FISCALITE',
        lignes: {
          create: [
            {
              ordre: 1,
              compteId: compte695.id,
              libelleLigne: `Charge d'impôt sur les bénéfices ${exercice.annee}`,
              montantDebit: dto.montantIs,
              montantCredit: 0,
            },
            {
              ordre: 2,
              compteId: compte444.id,
              libelleLigne: `État, impôt sur les sociétés exigible`,
              montantDebit: 0,
              montantCredit: dto.montantIs,
            },
          ],
        },
      },
    });

    return {
      ecritureId: ecriture.id,
      statut: 'BROUILLON',
      montantIs: dto.montantIs,
      message: 'Écriture d\'impôt sur les sociétés créée avec succès au statut BROUILLON.',
    };
  }
}
