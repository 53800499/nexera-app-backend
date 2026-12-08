import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RestitutionsService } from '../restitutions/restitutions.service';
import { AuditService } from './audit.service';

@Injectable()
export class EtatsFinanciersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly restitutionsService: RestitutionsService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * UC-17 : Générer les états financiers annuels (Système Normal / SMT)
   * Conformité SYSCOHADA (Bilan, Compte de Résultat, TFT).
   * Règle EF-062 : Total Actif === Total Passif.
   * Règle EF-063 : Edition définitive uniquement sur exercice CLOTURE ou ARCHIVE.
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
    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { id: exerciceId, tenantId },
    });

    if (!exercice) {
      throw new NotFoundException('Exercice comptable introuvable.');
    }

    const rawEdition = options.typeEdition || 'PROVISOIRE';
    const isDefinitif = rawEdition === 'DEFINITIF' || (rawEdition as string) === 'DEFINITIVE';
    const typeEditionPrisma = isDefinitif ? 'DEFINITIVE' : 'PROVISOIRE';
    if (isDefinitif && exercice.statut === 'OUVERT') {
      throw new ForbiddenException(
        'Règle EF-067 : Les états financiers définitifs ne peuvent être générés que sur un exercice au statut CLÔTURÉ ou ARCHIVÉ.',
      );
    }

    // Récupérer la balance générale 6 colonnes
    const balance = await this.restitutionsService.getBalanceGenerale(tenantId, {
      exerciceId,
    });

    // 1. Calcul du Compte de Résultat SYSCOHADA
    let produitsExploitation = 0;
    let chargesExploitation = 0;
    let produitsFinanciers = 0;
    let chargesFinancieres = 0;
    let produitsHao = 0;
    let chargesHao = 0;
    let impotSurResultat = 0;

    // 2. Calcul du Bilan SYSCOHADA
    let actifImmobilise = 0;
    let actifCirculant = 0;
    let tresorerieActif = 0;

    let capitauxPropres = 0;
    let dettesFinancieres = 0;
    let passifCirculant = 0;
    let tresoreriePassif = 0;

    for (const ligne of balance.lignes) {
      const num = ligne.numero;
      const soldeDeb = ligne.soldeFinalDebit;
      const soldeCred = ligne.soldeFinalCredit;
      const soldeNet = soldeDeb - soldeCred; // Positif si débiteur, négatif si créditeur

      // Compte de Résultat
      if (num.startsWith('70') || num.startsWith('71') || num.startsWith('72') || num.startsWith('73') || num.startsWith('74') || num.startsWith('75')) {
        produitsExploitation += soldeCred - soldeDeb;
      } else if (num.startsWith('60') || num.startsWith('61') || num.startsWith('62') || num.startsWith('63') || num.startsWith('64') || num.startsWith('65')) {
        chargesExploitation += soldeDeb - soldeCred;
      } else if (num.startsWith('77')) {
        produitsFinanciers += soldeCred - soldeDeb;
      } else if (num.startsWith('67')) {
        chargesFinancieres += soldeDeb - soldeCred;
      } else if (num.startsWith('82') || num.startsWith('84') || num.startsWith('86') || num.startsWith('88')) {
        produitsHao += soldeCred - soldeDeb;
      } else if (num.startsWith('81') || num.startsWith('83') || num.startsWith('85')) {
        chargesHao += soldeDeb - soldeCred;
      } else if (num.startsWith('89') || num.startsWith('695')) {
        impotSurResultat += soldeDeb - soldeCred;
      }

      // Bilan - Actif
      if (num.startsWith('2')) {
        // Immobilisations (brut net amortissement)
        if (num.startsWith('28') || num.startsWith('29')) {
          actifImmobilise -= (soldeCred - soldeDeb);
        } else {
          actifImmobilise += (soldeDeb - soldeCred);
        }
      } else if (num.startsWith('3') || (num.startsWith('41') || num.startsWith('445') || num.startsWith('46'))) {
        // Stocks et créances d'exploitation
        if (soldeNet > 0) actifCirculant += soldeNet;
        else passifCirculant += Math.abs(soldeNet);
      } else if (num.startsWith('5')) {
        // Trésorerie
        if (num.startsWith('56')) {
          // Crédits de trésorerie / découverts
          tresoreriePassif += (soldeCred - soldeDeb);
        } else {
          if (soldeNet > 0) tresorerieActif += soldeNet;
          else tresoreriePassif += Math.abs(soldeNet);
        }
      }

      // Bilan - Passif
      if (num.startsWith('10') || num.startsWith('11') || num.startsWith('12') || num.startsWith('14')) {
        capitauxPropres += (soldeCred - soldeDeb);
      } else if (num.startsWith('16') || num.startsWith('17') || num.startsWith('18')) {
        dettesFinancieres += (soldeCred - soldeDeb);
      } else if (num.startsWith('40') || num.startsWith('42') || num.startsWith('43') || num.startsWith('444')) {
        if (soldeNet < 0) passifCirculant += Math.abs(soldeNet);
        else actifCirculant += soldeNet;
      }
    }

    // Calculs intermédiaires de résultat
    const resultatExploitation = produitsExploitation - chargesExploitation;
    const resultatFinancier = produitsFinanciers - chargesFinancieres;
    const resultatActivitesOrdinaires = resultatExploitation + resultatFinancier;
    const resultatHao = produitsHao - chargesHao;
    const resultatNet = resultatActivitesOrdinaires + resultatHao - impotSurResultat;

    // Intégration du résultat net dans les capitaux propres au passif du bilan (compte 131/139)
    capitauxPropres += resultatNet;

    const totalActif = Math.round((actifImmobilise + actifCirculant + tresorerieActif) * 100) / 100;
    const totalPassif = Math.round((capitauxPropres + dettesFinancieres + passifCirculant + tresoreriePassif) * 100) / 100;

    const bilanEquilibre = Math.abs(totalActif - totalPassif) < 1.0;

    if (isDefinitif && !bilanEquilibre) {
      throw new BadRequestException(
        `Règle EF-066 : Déséquilibre du bilan détecté ! Total Actif (${totalActif}) != Total Passif (${totalPassif}).`,
      );
    }

    // Calcul du CA (comptes 70) et suggestion automatique SN vs SMT (EF-061 / §4.4)
    const caExercice = balance.lignes
      .filter((l: any) => String(l.numero).startsWith('70'))
      .reduce((s: number, l: any) => s + (Number(l.soldeFinalCredit || 0) - Number(l.soldeFinalDebit || 0)), 0);

    const [tenant, seuils, templateBilan] = await Promise.all([
      (this.prisma as any).tenant.findUnique({ where: { id: tenantId } }).catch(() => null),
      (this.prisma as any).comptaSeuilSystemeComptable.findFirst({ orderBy: { dateDebutValidite: 'desc' } }).catch(() => null),
      (this.prisma as any).comptaFinancialStatementTemplate.findFirst({
        where: { systemeComptable: options.systemeRetenu || 'SN', typeEtat: 'BILAN' },
        include: { lignes: { orderBy: { ordreAffichage: 'asc' } } },
        orderBy: { dateDebutValidite: 'desc' },
      }).catch(() => null),
    ]);

    const seuilSmt = seuils ? Number(seuils.seuilCaSmt) : 50000000;
    const systemeSuggere: 'SN' | 'SMT' = caExercice < seuilSmt ? 'SMT' : 'SN';
    const systemeRetenu: 'SN' | 'SMT' = options.systemeRetenu || (exercice.systemeComptable as 'SN' | 'SMT') || systemeSuggere;

    // Enregistrer la configuration retenue (EF-061)
    await (this.prisma as any).comptaFinancialStatementConfig.upsert({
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
    }).catch(() => {});

    // Helper pour agréger des comptes par préfixes
    const sumDebCred = (prefixes: string[], mode: 'DEBIT' | 'CREDIT' | 'NET_DEBIT' | 'NET_CREDIT') => {
      return balance.lignes
        .filter((l: any) => prefixes.some((p) => String(l.numero).startsWith(p)))
        .reduce((acc: number, l: any) => {
          const d = Number(l.soldeFinalDebit || 0);
          const c = Number(l.soldeFinalCredit || 0);
          if (mode === 'DEBIT') return acc + (d - c);
          if (mode === 'CREDIT') return acc + (c - d);
          if (mode === 'NET_DEBIT') return acc + Math.max(0, d - c);
          return acc + Math.max(0, c - d);
        }, 0);
    };

    // Postes détaillés du Bilan SYSCOHADA (SN)
    const postesBilan = [
      { ref: 'AD', section: 'ACTIF', libelle: 'Immobilisations incorporelles', brut: sumDebCred(['21'], 'DEBIT'), amort: sumDebCred(['281', '291'], 'CREDIT') },
      { ref: 'AJ', section: 'ACTIF', libelle: 'Terrains', brut: sumDebCred(['22'], 'DEBIT'), amort: sumDebCred(['282', '292'], 'CREDIT') },
      { ref: 'AK', section: 'ACTIF', libelle: 'Bâtiments', brut: sumDebCred(['23'], 'DEBIT'), amort: sumDebCred(['283', '293'], 'CREDIT') },
      { ref: 'AM', section: 'ACTIF', libelle: 'Matériel, mobilier et actifs biologiques', brut: sumDebCred(['24'], 'DEBIT'), amort: sumDebCred(['284', '294'], 'CREDIT') },
      { ref: 'AQ', section: 'ACTIF', libelle: 'Immobilisations financières', brut: sumDebCred(['26', '27'], 'DEBIT'), amort: sumDebCred(['296', '297'], 'CREDIT') },
      { ref: 'BB', section: 'ACTIF', libelle: 'Stocks et en-cours', brut: sumDebCred(['31', '32', '33', '34', '35', '36', '37', '38'], 'DEBIT'), amort: sumDebCred(['39'], 'CREDIT') },
      { ref: 'BI', section: 'ACTIF', libelle: 'Clients', brut: sumDebCred(['41'], 'NET_DEBIT'), amort: sumDebCred(['491'], 'CREDIT') },
      { ref: 'BJ', section: 'ACTIF', libelle: 'Autres créances', brut: sumDebCred(['445', '46', '47'], 'NET_DEBIT'), amort: 0 },
      { ref: 'BS', section: 'ACTIF', libelle: 'Banques, chèques postaux, caisse et assimilés', brut: sumDebCred(['51', '52', '53', '54', '57'], 'NET_DEBIT'), amort: 0 },
      { ref: 'CA', section: 'PASSIF', libelle: 'Capital', brut: sumDebCred(['101', '102', '103', '104'], 'CREDIT'), amort: 0 },
      { ref: 'CF', section: 'PASSIF', libelle: 'Réserves indisponibles & libres', brut: sumDebCred(['11'], 'CREDIT'), amort: 0 },
      { ref: 'CH', section: 'PASSIF', libelle: 'Report à nouveau (+ ou -)', brut: sumDebCred(['12'], 'CREDIT'), amort: 0 },
      { ref: 'CJ', section: 'PASSIF', libelle: 'Résultat net de l’exercice (bénéfice + ou perte -)', brut: resultatNet, amort: 0 },
      { ref: 'DA', section: 'PASSIF', libelle: 'Emprunts et dettes financières diverses', brut: sumDebCred(['16', '17', '18'], 'CREDIT'), amort: 0 },
      { ref: 'DJ', section: 'PASSIF', libelle: 'Fournisseurs d’exploitation', brut: sumDebCred(['40'], 'NET_CREDIT'), amort: 0 },
      { ref: 'DK', section: 'PASSIF', libelle: 'Dettes fiscales et sociales', brut: sumDebCred(['42', '43', '443', '444', '447'], 'NET_CREDIT'), amort: 0 },
      { ref: 'DQ', section: 'PASSIF', libelle: 'Banques, crédits d’escompte et de trésorerie', brut: sumDebCred(['56', '52', '57'], 'NET_CREDIT'), amort: 0 },
    ].map((p) => ({ ...p, net: p.brut - p.amort }));

    // Postes détaillés du Compte de Résultat SYSCOHADA (avec distinction EF-063 RP-66 / RP-HAO)
    const ventesMarchandises = sumDebCred(['701'], 'CREDIT');
    const achatsMarchandises = sumDebCred(['601'], 'DEBIT');
    const varStocksMarch = sumDebCred(['6031'], 'DEBIT');
    const margeCommerciale = ventesMarchandises - achatsMarchandises - varStocksMarch;
    const chiffreAffaires = caExercice;
    const chargesPersonnel = sumDebCred(['66'], 'DEBIT');
    const dotationsAmort = sumDebCred(['681', '691'], 'DEBIT');
    const autresChargesHao = sumDebCred(['83', '85'], 'DEBIT');
    const ebe = resultatExploitation + dotationsAmort;

    const postesResultat = [
      { ref: 'TA', refOfficielle: 'TA', libelle: 'Ventes de marchandises', signe: '+', montant: ventesMarchandises },
      { ref: 'RA', refOfficielle: 'RA', libelle: 'Achats de marchandises', signe: '-', montant: achatsMarchandises },
      { ref: 'RB', refOfficielle: 'RB', libelle: 'Variation de stocks de marchandises', signe: '-/+', montant: varStocksMarch },
      { ref: 'XA', refOfficielle: 'XA', libelle: 'MARGE COMMERCIALE', signe: '=', montant: margeCommerciale, total: true },
      { ref: 'XB', refOfficielle: 'XB', libelle: 'CHIFFRE D’AFFAIRES (TA + TC + TD)', signe: '=', montant: chiffreAffaires, total: true },
      { ref: 'RP-66', refOfficielle: 'RP', libelle: 'Charges de personnel (Compte 66)', signe: '-', montant: chargesPersonnel },
      { ref: 'XD', refOfficielle: 'XD', libelle: 'EXCÉDENT BRUT D’EXPLOITATION (EBE)', signe: '=', montant: ebe, total: true },
      { ref: 'XE', refOfficielle: 'XE', libelle: 'RÉSULTAT D’EXPLOITATION', signe: '=', montant: resultatExploitation, total: true },
      { ref: 'XF', refOfficielle: 'XF', libelle: 'RÉSULTAT FINANCIER', signe: '=', montant: resultatFinancier, total: true },
      { ref: 'XG', refOfficielle: 'XG', libelle: 'RÉSULTAT DES ACTIVITÉS ORDINAIRES', signe: '=', montant: resultatActivitesOrdinaires, total: true },
      { ref: 'RP-HAO', refOfficielle: 'RP', libelle: 'Autres charges H.A.O. (Comptes 83/85)', signe: '-', montant: autresChargesHao },
      { ref: 'XH', refOfficielle: 'XH', libelle: 'RÉSULTAT HORS ACTIVITÉS ORDINAIRES (HAO)', signe: '=', montant: resultatHao, total: true },
      { ref: 'RS', refOfficielle: 'RS', libelle: 'Impôts sur le résultat', signe: '-', montant: impotSurResultat },
      { ref: 'XI', refOfficielle: 'XI', libelle: 'RÉSULTAT NET DE L’EXERCICE', signe: '=', montant: resultatNet, total: true },
    ];

    // Calcul TFT méthode indirecte (§4.6)
    const valeurComptableCessions = sumDebCred(['654'], 'DEBIT');
    const produitsCessions = sumDebCred(['754'], 'CREDIT');
    const cafg = ebe - valeurComptableCessions + produitsCessions + produitsFinanciers + produitsHao - chargesFinancieres - chargesHao - impotSurResultat;
    const varStocks = sumDebCred(['3'], 'DEBIT');
    const varCreances = sumDebCred(['41', '445', '46'], 'NET_DEBIT');
    const varDettes = sumDebCred(['40', '42', '43', '444'], 'NET_CREDIT');
    const varBfr = varStocks + varCreances - varDettes;
    const fluxOperationnels = cafg - varBfr;
    const fluxInvestissement = -(sumDebCred(['21', '22', '23', '24', '26', '27'], 'DEBIT') - produitsCessions);
    const fluxFinancement = sumDebCred(['10', '16', '17', '18'], 'CREDIT');
    const tresorerieDebut = balance.totaux.soldeInitialDebit - balance.totaux.soldeInitialCredit;
    const tresorerieFin = tresorerieActif - tresoreriePassif;

    // Notes Annexes structurées (EF-060 / UC-17)
    const notesAnnexesData = [
      { numeroNote: 'NOTE_1', libelleNote: 'Dettes garanties par des sûretés réelles & Engagements', contenuJson: { dettesFinancieres, montant: dettesFinancieres } },
      { numeroNote: 'NOTE_3A', libelleNote: 'Immobilisations brutes et amortissements', contenuJson: { actifImmobiliseBrut: sumDebCred(['21', '22', '23', '24', '26', '27'], 'DEBIT'), amortissements: sumDebCred(['28', '29'], 'CREDIT'), net: actifImmobilise } },
      { numeroNote: 'NOTE_6', libelleNote: 'Stocks et en-cours', contenuJson: { stocks: sumDebCred(['3'], 'DEBIT') } },
      { numeroNote: 'NOTE_7', libelleNote: 'Clients et comptes rattachés', contenuJson: { clients: sumDebCred(['41'], 'NET_DEBIT') } },
      { numeroNote: 'NOTE_17', libelleNote: 'Fournisseurs d’exploitation', contenuJson: { fournisseurs: sumDebCred(['40'], 'NET_CREDIT') } },
      { numeroNote: 'NOTE_21', libelleNote: 'Chiffre d’affaires et autres produits', contenuJson: { chiffreAffaires, produitsExploitation } },
      { numeroNote: 'NOTE_27', libelleNote: 'Charges de personnel', contenuJson: { chargesPersonnel } },
      { numeroNote: 'NOTE_36', libelleNote: 'Table des codes et identification entité', contenuJson: { raisonSociale: tenant?.name || '', ifu: tenant?.taxIdNumber || '', pays: 'BJ', systemeRetenu } },
    ];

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
          create: notesAnnexesData,
        },
      },
      include: { notesAnnexes: true },
    });

    await this.auditService.tracer(tenantId, 'ETATS_FINANCIERS', 'GENERATION_ETATS_FINANCIERS', userId || 'SYSTEM', {
      entiteType: 'ComptaEtatFinancierGenere',
      entiteId: etatGenere.id,
      detailsJson: { systemeRetenu, typeEdition: typeEditionPrisma, totalActif, totalPassif, resultatNet },
    }).catch(() => {});

    return {
      id: etatGenere.id,
      exerciceId,
      annee: exercice.annee ?? (exercice.dateDebut ? new Date(exercice.dateDebut).getFullYear() : new Date().getFullYear()),
      systemeComptable: systemeRetenu,
      systemeSuggere,
      caExercice,
      seuilSmt,
      typeEdition: typeEditionPrisma,
      genereLe: etatGenere.genereLe,
      entite: {
        nom: tenant?.name || 'Entreprise',
        ifu: tenant?.taxIdNumber || tenant?.registrationNumber || '',
        rccm: tenant?.registrationNumber || '',
      },
      modeleOfficielConfigure: Boolean(templateBilan),
      bilan: {
        actif: {
          actifImmobilise,
          actifCirculant,
          tresorerieActif,
          totalActif,
        },
        passif: {
          capitauxPropres,
          dettesFinancieres,
          passifCirculant,
          tresoreriePassif,
          totalPassif,
        },
        equilibre: bilanEquilibre,
        ecart: Math.abs(totalActif - totalPassif),
      },
      postesBilan,
      compteResultat: {
        produitsExploitation,
        chargesExploitation,
        resultatExploitation,
        produitsFinanciers,
        chargesFinancieres,
        resultatFinancier,
        resultatActivitesOrdinaires,
        produitsHao,
        chargesHao,
        resultatHao,
        impotSurResultat,
        resultatNet,
      },
      postesResultat,
      fluxTresorerie: {
        cafg,
        variationBfr: varBfr,
        fluxOperationnels,
        fluxInvestissement,
        fluxFinancement,
        tresorerieNetteDebut: tresorerieDebut,
        variationTresorerie: tresorerieFin - tresorerieDebut,
        tresorerieNetteFin: tresorerieFin,
      },
      notesAnnexes: etatGenere.notesAnnexes,
    };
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
