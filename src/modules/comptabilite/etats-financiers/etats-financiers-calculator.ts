import {
  BILAN_ACTIF_MAPPINGS,
  BILAN_PASSIF_MAPPINGS,
  BalanceAccountItem,
  NOTES_SMT_LIST,
  NOTES_SN_LIST,
  RESULTAT_MAPPINGS,
  TFT_MAPPINGS,
  matchAccountPrefixes,
} from './syscohada-mapping';

export interface EntiteMetadata {
  nom: string;
  ifu: string;
  rccm: string;
  adresse: string;
  paysCode: string;
  devise: string;
  exerciceClos: string; // ex: '31-12-2026'
  anneeN: number;
  anneeN1: number;
  dureeMois: number;
}

export interface PosteBilanComputed {
  ref: string;
  row: number;
  section: 'ACTIF' | 'PASSIF';
  libelle: string;
  noteRef?: string;
  isTotal?: boolean;
  isSectionHeader?: boolean;
  brutN: number;
  amortProvN: number;
  netN: number;
  netN1: number;
}

export interface PosteResultatComputed {
  code: string;
  refExcel: string;
  row: number;
  libelle: string;
  signe: string;
  noteRef?: string;
  isTotal?: boolean;
  netN: number;
  netN1: number;
}

export interface PosteTftComputed {
  ref: string;
  row: number;
  libelle: string;
  isTotal?: boolean;
  isHeader?: boolean;
  montantN: number;
  montantN1: number;
}

export interface NoteListeStatus {
  numeroNote: string;
  libelleNote: string;
  row: number;
  applicable: boolean;
}

export interface NoteAnnexeComputed {
  numeroNote: string;
  libelleNote: string;
  applicable: boolean;
  contenuJson: Record<string, any>;
}

export interface ExtraNotesData {
  /** Mouvements de l'exercice N sur comptes de classe 2 (débit/crédit) */
  classe2Movements?: Array<{ numero: string; intitule: string; debit: number; credit: number }>;
  /** Lignes de trésorerie (52/57) pour Note 4 SMT */
  tresorerieJournalLines?: Array<{
    date: string;
    libelle: string;
    recette: number;
    depense: number;
    ventilation: string;
  }>;
  /** Factures clients non soldées pour SMT Créances & ventilation échéances Note 7 */
  creancesClients?: Array<{ date: string; numero: string; client: string; montant: number; datePaiement?: string }>;
  /** Dettes fournisseurs à payer pour SMT Dettes & Note 17 */
  dettesFournisseurs?: Array<{ date: string; numero: string; fournisseur: string; montant: number; datePaiement?: string }>;
  /** Stock items réels si disponibles pour SMT Note 2 */
  stockItems?: Array<{ reference: string; designation: string; quantite: number; prixUnitaire: number; montant: number }>;
  /** Date du dernier inventaire validé (module stock InventorySession) pour Note 6 */
  inventaireStock?: {
    dateInventaire: string;
    numeroSession: string;
    entrepot?: string;
    nbLignes?: number;
  };
  /** Dernier rapprochement bancaire (ComptaReleveBancaire) pour Note 11 */
  rapprochementBancaire?: {
    dateDernierReleve: string;
    journalLibelle?: string;
    nbLignesRapprochees?: number;
  };
  /** Ventilation des échéances clients issues des factures ouvertes (Note 7 cols F/G/H) */
  echeancesClients?: {
    unAnAuPlus: number;
    unADeuxAns: number;
    plusDeDeuxAns: number;
  };
  /** Ventilation des échéances fournisseurs issues des factures d'achat ouvertes (Note 17 cols F/G/H) */
  echeancesFournisseurs?: {
    unAnAuPlus: number;
    unADeuxAns: number;
    plusDeDeuxAns: number;
  };
  /** Synthèse registre des immobilisations (FixedAsset) pour enrichir Note 3A/3C/3D */
  immobilisationsDetail?: {
    totalBrut: number;
    totalDotationsExercice: number;
    nbActifs: number;
    nbCessions: number;
    plusMoinsValues: number;
  };
  /** Historique multi-exercices (N-1 à N-4) pour Note 31 */
  historiqueExercices?: Array<{
    annee: number;
    capital: number;
    chiffreAffaires: number;
    rao: number;
    participation: number;
    impot: number;
    resultatNet: number;
    masseSalariale: number;
    avantagesSociaux: number;
  }>;
  /** Informations fiscales & juridiques (TaxContribuable + TenantSettings) pour Notes 2, 13, 36 */
  infosFiscales?: {
    secteurActivite?: string;
    regimeCode?: string;
    regimeLibelle?: string;
    centreImpots?: string;
    capitalDeclare?: string;
  };
  /** Effectif & masse salariale RH ventilés par catégorie/statut pour Note 27B */
  rhStats?: {
    totalEmployes: number;
    nationauxH: number;
    nationauxF: number;
    ohadaH: number;
    ohadaF: number;
    horsOhadaH: number;
    horsOhadaF: number;
    masseSalarialeAnnuelle: number;
    parCategorie?: Record<
      'YA' | 'YB' | 'YC' | 'YD' | 'YF' | 'YG',
      {
        natH: number;
        natF: number;
        ohH: number;
        ohF: number;
        horsH: number;
        horsF: number;
        totEff: number;
        msNatH: number;
        msNatF: number;
        msOhH: number;
        msOhF: number;
        msHorsH: number;
        msHorsF: number;
        totMs: number;
      }
    >;
  };
}

export interface SmtComputedData {
  bilan: {
    actif: Array<{ code: string; row: number; libelle: string; noteRef?: string; isTotal?: boolean; netN: number; netN1: number }>;
    passif: Array<{ code: string; row: number; libelle: string; noteRef?: string; isTotal?: boolean; netN: number; netN1: number }>;
    totalActifN: number;
    totalActifN1: number;
    totalPassifN: number;
    totalPassifN1: number;
  };
  resultat: {
    lignes: Array<{ code: string; row: number; libelle: string; noteRef?: string; isTotal?: boolean; montantN: number; montantN1: number }>;
    totalRecettesN: number;
    totalRecettesN1: number;
    totalDepensesN: number;
    totalDepensesN1: number;
    soldeRecettesDepensesN: number;
    soldeRecettesDepensesN1: number;
    resultatExerciceN: number;
    resultatExerciceN1: number;
  };
  note1Materiel: Array<{ date: string; designation: string; montant: number; dateSortie?: string; prixCession?: number }>;
  note2Stocks: {
    lignes: Array<{ reference: string; designation: string; quantite: number; prixUnitaire: number; montant: number }>;
    stockFinal: number;
    stockInitial: number;
  };
  note3CreancesDettes: {
    creances: Array<{ date: string; nom: string; montantFin: number; montantDebut: number; variationPct: number | null }>;
    dettes: Array<{ date: string; nom: string; montantFin: number; montantDebut: number; variationPct: number | null }>;
    totalCreancesFin: number;
    totalCreancesDebut: number;
    totalDettesFin: number;
    totalDettesDebut: number;
  };
  note4Tresorerie: {
    reportANouveau: number;
    lignes: Array<{ date: string; libelle: string; recette: number; depense: number; solde: number; ventilation: string }>;
    soldeAReporter: number;
  };
  creancesImpayees: Array<{ date: string; numeroFacture: string; client: string; montant: number; datePaiement?: string }>;
  dettesAPayer: Array<{ date: string; numeroFacture: string; fournisseur: string; montant: number; datePaiement?: string }>;
}

const r2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function sumMatching(
  balance: BalanceAccountItem[],
  includes?: string[],
  excludes?: string[],
  mode: 'DEBIT_MINUS_CREDIT' | 'CREDIT_MINUS_DEBIT' | 'DEBIT_ONLY' | 'CREDIT_ONLY' = 'DEBIT_MINUS_CREDIT',
): number {
  let total = 0;
  for (const acc of balance) {
    if (!matchAccountPrefixes(acc.numero, includes, excludes)) continue;
    const netDebit = acc.totalDebit - acc.totalCredit;
    if (mode === 'DEBIT_MINUS_CREDIT') {
      total += netDebit;
    } else if (mode === 'CREDIT_MINUS_DEBIT') {
      total += -netDebit;
    } else if (mode === 'DEBIT_ONLY') {
      if (netDebit > 0) total += netDebit;
    } else if (mode === 'CREDIT_ONLY') {
      if (netDebit < 0) total += -netDebit;
    }
  }
  return r2(total);
}

function pctVar(n: number, n1: number): number | null {
  if (!n1 || Math.abs(n1) < 0.01) return null;
  return r2(((n - n1) / Math.abs(n1)) * 100);
}

export function computeDureeMois(dateDebut?: Date | string, dateFin?: Date | string): number {
  if (!dateDebut || !dateFin) return 12;
  const d1 = new Date(dateDebut);
  const d2 = new Date(dateFin);
  if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 12;
  const months =
    (d2.getFullYear() - d1.getFullYear()) * 12 +
    (d2.getMonth() - d1.getMonth()) +
    (d2.getDate() >= 25 && d1.getDate() <= 5 ? 1 : 0);
  return Math.max(1, Math.min(24, months || 12));
}

export function formatExerciceClos(dateFin?: Date | string, fallbackYear?: number): string {
  if (dateFin) {
    const d = new Date(dateFin);
    if (!isNaN(d.getTime())) {
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      return `${dd}-${mm}-${d.getFullYear()}`;
    }
  }
  return `31-12-${fallbackYear || new Date().getFullYear()}`;
}

export function computeResultatSN(
  balanceN: BalanceAccountItem[],
  balanceN1: BalanceAccountItem[],
): { postes: PosteResultatComputed[]; mapN: Record<string, number>; mapN1: Record<string, number> } {
  const mapN: Record<string, number> = {};
  const mapN1: Record<string, number> = {};

  const evalSingle = (bal: BalanceAccountItem[], def: (typeof RESULTAT_MAPPINGS)[number]): number => {
    if (def.kind === 'SUBTOTAL') return 0;
    if (def.kind === 'PRODUIT' || def.kind === 'VARIATION_PRODUIT') {
      // Produits: crédit - débit (positif si solde créditeur)
      return sumMatching(bal, def.accountPrefixes, def.accountExcludes, 'CREDIT_MINUS_DEBIT');
    }
    // Charges et variations de stocks (603x): crédit - débit -> charge nette (débit > crédit) négative
    return sumMatching(bal, def.accountPrefixes, def.accountExcludes, 'CREDIT_MINUS_DEBIT');
  };

  for (const def of RESULTAT_MAPPINGS) {
    if (def.kind !== 'SUBTOTAL') {
      mapN[def.code] = evalSingle(balanceN, def);
      mapN1[def.code] = evalSingle(balanceN1, def);
    }
  }

  for (const def of RESULTAT_MAPPINGS) {
    if (def.kind === 'SUBTOTAL' && def.formulaCodes) {
      mapN[def.code] = r2(
        def.formulaCodes.reduce((acc, f) => acc + (mapN[f.code] || 0) * f.sign, 0),
      );
      mapN1[def.code] = r2(
        def.formulaCodes.reduce((acc, f) => acc + (mapN1[f.code] || 0) * f.sign, 0),
      );
    }
  }

  const postes: PosteResultatComputed[] = RESULTAT_MAPPINGS.map((def) => ({
    code: def.code,
    refExcel: def.refExcel,
    row: def.row,
    libelle: def.libelle,
    signe: def.signe,
    noteRef: def.noteRef,
    isTotal: def.isTotal,
    netN: mapN[def.code] || 0,
    netN1: mapN1[def.code] || 0,
  }));

  return { postes, mapN, mapN1 };
}

export function computeBilanSN(
  balanceN: BalanceAccountItem[],
  balanceN1: BalanceAccountItem[],
  resultatNetN: number,
  resultatNetN1: number,
): {
  postes: PosteBilanComputed[];
  mapN: Record<string, { brut: number; amort: number; net: number }>;
  mapN1: Record<string, { brut: number; amort: number; net: number }>;
} {
  const mapN: Record<string, { brut: number; amort: number; net: number }> = {};
  const mapN1: Record<string, { brut: number; amort: number; net: number }> = {};

  // Actif leaf rows
  for (const def of BILAN_ACTIF_MAPPINGS) {
    if (def.subtotalRefs) continue;
    const mode = def.reciprocalMode === 'DEBIT_ONLY' ? 'DEBIT_ONLY' : 'DEBIT_MINUS_CREDIT';
    const brutN = sumMatching(balanceN, def.brutPrefixes, def.brutExcludes, mode);
    const amortN = sumMatching(balanceN, def.amortPrefixes, def.amortExcludes, 'CREDIT_MINUS_DEBIT');
    const netN = r2(brutN - amortN);

    const brutN1 = sumMatching(balanceN1, def.brutPrefixes, def.brutExcludes, mode);
    const amortN1 = sumMatching(balanceN1, def.amortPrefixes, def.amortExcludes, 'CREDIT_MINUS_DEBIT');
    const netN1 = r2(brutN1 - amortN1);

    mapN[def.ref] = { brut: brutN, amort: amortN, net: netN };
    mapN1[def.ref] = { brut: brutN1, amort: amortN1, net: netN1 };
  }

  // Actif subtotals / totals bottom-up
  for (const def of BILAN_ACTIF_MAPPINGS) {
    if (!def.subtotalRefs) continue;
    const sumRefs = (m: typeof mapN) =>
      def.subtotalRefs!.reduce(
        (acc, r) => ({
          brut: r2(acc.brut + (m[r]?.brut || 0)),
          amort: r2(acc.amort + (m[r]?.amort || 0)),
          net: r2(acc.net + (m[r]?.net || 0)),
        }),
        { brut: 0, amort: 0, net: 0 },
      );
    mapN[def.ref] = sumRefs(mapN);
    mapN1[def.ref] = sumRefs(mapN1);
  }

  // Passif leaf rows
  for (const def of BILAN_PASSIF_MAPPINGS) {
    if (def.subtotalRefs) continue;
    const mode = def.reciprocalMode === 'CREDIT_ONLY' ? 'CREDIT_ONLY' : 'CREDIT_MINUS_DEBIT';
    let valN = sumMatching(balanceN, def.brutPrefixes, def.brutExcludes, mode);
    let valN1 = sumMatching(balanceN1, def.brutPrefixes, def.brutExcludes, mode);

    // Résultat net (CJ): compte 13 + résultat net issu des comptes 6/7/8 non encore soldés
    if (def.ref === 'CJ') {
      valN = r2(valN + resultatNetN);
      valN1 = r2(valN1 + resultatNetN1);
    }

    mapN[def.ref] = { brut: valN, amort: 0, net: valN };
    mapN1[def.ref] = { brut: valN1, amort: 0, net: valN1 };
  }

  // Passif subtotals / totals bottom-up
  for (const def of BILAN_PASSIF_MAPPINGS) {
    if (!def.subtotalRefs) continue;
    const sumRefs = (m: typeof mapN) =>
      def.subtotalRefs!.reduce(
        (acc, r) => ({
          brut: r2(acc.brut + (m[r]?.net || 0)),
          amort: 0,
          net: r2(acc.net + (m[r]?.net || 0)),
        }),
        { brut: 0, amort: 0, net: 0 },
      );
    mapN[def.ref] = sumRefs(mapN);
    mapN1[def.ref] = sumRefs(mapN1);
  }

  const postes: PosteBilanComputed[] = [
    ...BILAN_ACTIF_MAPPINGS.map((def) => ({
      ref: def.ref,
      row: def.row,
      section: 'ACTIF' as const,
      libelle: def.libelle,
      noteRef: def.noteRef,
      isTotal: def.isTotal,
      isSectionHeader: def.isSectionHeader,
      brutN: mapN[def.ref]?.brut || 0,
      amortProvN: mapN[def.ref]?.amort || 0,
      netN: mapN[def.ref]?.net || 0,
      netN1: mapN1[def.ref]?.net || 0,
    })),
    ...BILAN_PASSIF_MAPPINGS.map((def) => ({
      ref: def.ref,
      row: def.row,
      section: 'PASSIF' as const,
      libelle: def.libelle,
      noteRef: def.noteRef,
      isTotal: def.isTotal,
      isSectionHeader: def.isSectionHeader,
      brutN: mapN[def.ref]?.net || 0,
      amortProvN: 0,
      netN: mapN[def.ref]?.net || 0,
      netN1: mapN1[def.ref]?.net || 0,
    })),
  ];

  return { postes, mapN, mapN1 };
}

export function computeTftSN(
  bilanN: Record<string, { brut: number; amort: number; net: number }>,
  bilanN1: Record<string, { brut: number; amort: number; net: number }>,
  resN: Record<string, number>,
  resN1: Record<string, number>,
  balanceN: BalanceAccountItem[],
  balanceN1: BalanceAccountItem[],
): { postes: PosteTftComputed[]; mapN: Record<string, number>; mapN1: Record<string, number> } {
  // CAFG (Note 34): EBE + 654 - 754 + TK + TM + TO + RM + RP(HAO) + RQ + RS (avec charges en négatif)
  const computeCafg = (res: Record<string, number>, bal: BalanceAccountItem[]) => {
    const vncCourante654 = Math.abs(sumMatching(bal, ['654'], undefined, 'DEBIT_MINUS_CREDIT'));
    const prodCourante754 = Math.abs(sumMatching(bal, ['754'], undefined, 'CREDIT_MINUS_DEBIT'));
    return r2(
      (res.XD || 0) +
        vncCourante654 -
        prodCourante754 +
        (res.TK || 0) +
        (res.TM || 0) +
        (res.TO || 0) +
        (res.RM || 0) +
        (res.RP || 0) +
        (res.RQ || 0) +
        (res.RS || 0),
    );
  };

  const zaN = r2((bilanN1.BT?.net || 0) - (bilanN1.DT?.net || 0));
  const faN = computeCafg(resN, balanceN);
  const fbN = r2(-((bilanN.BA?.net || 0) - (bilanN1.BA?.net || 0)));
  const fcN = r2(-((bilanN.BB?.net || 0) - (bilanN1.BB?.net || 0)));
  const creancesN = (bilanN.BH?.net || 0) + (bilanN.BI?.net || 0) + (bilanN.BJ?.net || 0);
  const creancesN1 = (bilanN1.BH?.net || 0) + (bilanN1.BI?.net || 0) + (bilanN1.BJ?.net || 0);
  const fdN = r2(-(creancesN - creancesN1));
  const passifCircExplN = (bilanN.DP?.net || 0) - (bilanN.DH?.net || 0);
  const passifCircExplN1 = (bilanN1.DP?.net || 0) - (bilanN1.DH?.net || 0);
  const feN = r2(passifCircExplN - passifCircExplN1);
  const bfrN = r2(fbN + fcN + fdN + feN);
  const zbN = r2(faN + bfrN);

  // Investissements (à partir de la variation brute d'actifs immobilisés + cessions 82)
  const deltaBrutIncorp = r2((bilanN.AD?.brut || 0) - (bilanN1.AD?.brut || 0));
  const deltaBrutCorp = r2(((bilanN.AI?.brut || 0) + (bilanN.AP?.brut || 0)) - ((bilanN1.AI?.brut || 0) + (bilanN1.AP?.brut || 0)));
  const deltaBrutFin = r2((bilanN.AQ?.brut || 0) - (bilanN1.AQ?.brut || 0));
  const vncSortiesIncorpCorp = Math.abs(sumMatching(balanceN, ['811', '812'], undefined, 'DEBIT_MINUS_CREDIT'));
  const vncSortiesFin = Math.abs(sumMatching(balanceN, ['816'], undefined, 'DEBIT_MINUS_CREDIT'));
  const fiN = Math.abs(sumMatching(balanceN, ['821', '822'], undefined, 'CREDIT_MINUS_DEBIT'));
  const fjN = Math.abs(sumMatching(balanceN, ['826'], undefined, 'CREDIT_MINUS_DEBIT'));

  const ffN = r2(-Math.max(0, deltaBrutIncorp));
  const fgN = r2(-Math.max(0, deltaBrutCorp + vncSortiesIncorpCorp));
  const fhN = r2(-Math.max(0, deltaBrutFin + vncSortiesFin));
  const zcN = r2(ffN + fgN + fhN + fiN + fjN);

  // Financement capitaux propres
  const capN = (bilanN.CA?.net || 0) + (bilanN.CD?.net || 0);
  const capN1 = (bilanN1.CA?.net || 0) + (bilanN1.CD?.net || 0);
  const fkN = r2(Math.max(0, capN - capN1));
  const fmN = r2(-Math.max(0, capN1 - capN));
  const flN = r2(Math.max(0, (bilanN.CL?.net || 0) - (bilanN1.CL?.net || 0)));
  const fnN = 0; // Dividendes versés (calculables si affectation N-1 tracée)
  const zdN = r2(fkN + flN + fmN + fnN);

  // Financement capitaux étrangers
  const empN = (bilanN.DA?.net || 0) + (bilanN.DB?.net || 0);
  const empN1 = (bilanN1.DA?.net || 0) + (bilanN1.DB?.net || 0);
  const foN = r2(Math.max(0, (bilanN.DA?.net || 0) - (bilanN1.DA?.net || 0)));
  const fpN = r2(Math.max(0, (bilanN.DB?.net || 0) - (bilanN1.DB?.net || 0)));
  const fqN = r2(-Math.max(0, empN1 - empN));
  const zeN = r2(foN + fpN + fqN);
  const zfN = r2(zdN + zeN);
  const zgN = r2(zbN + zcN + zfN);
  const zhN = r2(zaN + zgN);

  const faN1 = computeCafg(resN1, balanceN1);

  const mapN: Record<string, number> = {
    ZA: zaN, FA: faN, FB: fbN, FC: fcN, FD: fdN, FE: feN, BFR: bfrN, ZB: zbN,
    FF: ffN, FG: fgN, FH: fhN, FI: fiN, FJ: fjN, ZC: zcN,
    FK: fkN, FL: flN, FM: fmN, FN: fnN, ZD: zdN,
    FO: foN, FP: fpN, FQ: fqN, ZE: zeN, ZF: zfN, ZG: zgN, ZH: zhN,
  };

  const mapN1: Record<string, number> = {
    ZA: 0, FA: faN1, FB: 0, FC: 0, FD: 0, FE: 0, BFR: 0, ZB: faN1,
    FF: 0, FG: 0, FH: 0, FI: 0, FJ: 0, ZC: 0,
    FK: 0, FL: 0, FM: 0, FN: 0, ZD: 0,
    FO: 0, FP: 0, FQ: 0, ZE: 0, ZF: 0, ZG: faN1,
    ZH: r2((bilanN1.BT?.net || 0) - (bilanN1.DT?.net || 0)),
  };

  const postes: PosteTftComputed[] = TFT_MAPPINGS.map((m) => ({
    ref: m.ref,
    row: m.row,
    libelle: m.libelle,
    isTotal: m.isTotal,
    isHeader: m.isHeader,
    montantN: mapN[m.ref] || 0,
    montantN1: mapN1[m.ref] || 0,
  }));

  return { postes, mapN, mapN1 };
}

export function computeNotesSN(
  entite: EntiteMetadata,
  balanceN: BalanceAccountItem[],
  balanceN1: BalanceAccountItem[],
  bilanN: Record<string, { brut: number; amort: number; net: number }>,
  bilanN1: Record<string, { brut: number; amort: number; net: number }>,
  resN: Record<string, number>,
  resN1: Record<string, number>,
  tftN: Record<string, number>,
  extras: ExtraNotesData = {},
): { listeNotes: NoteListeStatus[]; notesAnnexes: NoteAnnexeComputed[] } {
  const hasPrefixActivity = (prefixes?: string[]) => {
    if (!prefixes || prefixes.length === 0) return false;
    return (
      balanceN.some((a) => matchAccountPrefixes(a.numero, prefixes) && (Math.abs(a.totalDebit) > 0.01 || Math.abs(a.totalCredit) > 0.01)) ||
      balanceN1.some((a) => matchAccountPrefixes(a.numero, prefixes) && (Math.abs(a.totalDebit) > 0.01 || Math.abs(a.totalCredit) > 0.01))
    );
  };

  const rowPair = (
    libelle: string,
    prefixesN: string[],
    mode: 'DEBIT_MINUS_CREDIT' | 'CREDIT_MINUS_DEBIT' | 'DEBIT_ONLY' | 'CREDIT_ONLY' = 'DEBIT_MINUS_CREDIT',
    excludes?: string[],
  ) => {
    const valN = Math.abs(sumMatching(balanceN, prefixesN, excludes, mode));
    const valN1 = Math.abs(sumMatching(balanceN1, prefixesN, excludes, mode));
    return { libelle, anneeN: r2(valN), anneeN1: r2(valN1), variationAbs: r2(valN - valN1), variationPct: pctVar(valN, valN1) };
  };

  const rh = extras.rhStats;
  const note35Applicable = (rh?.totalEmployes || 0) > 250;

  const cafgN = tftN.FA || 0;
  const fondsRoulementN = r2((bilanN.DF?.net || 0) - (bilanN.AZ?.net || 0));
  const fondsRoulementN1 = r2((bilanN1.DF?.net || 0) - (bilanN1.AZ?.net || 0));
  const bfgN = r2((bilanN.BK?.net || 0) - (bilanN.DP?.net || 0));
  const bfgN1 = r2((bilanN1.BK?.net || 0) - (bilanN1.DP?.net || 0));
  const tresoNetteN = r2((bilanN.BT?.net || 0) - (bilanN.DT?.net || 0));
  const tresoNetteN1 = r2((bilanN1.BT?.net || 0) - (bilanN1.DT?.net || 0));
  const endettementNetN = r2((bilanN.DA?.net || 0) + (bilanN.DB?.net || 0) + (bilanN.DT?.net || 0) - (bilanN.BT?.net || 0));
  const endettementNetN1 = r2((bilanN1.DA?.net || 0) + (bilanN1.DB?.net || 0) + (bilanN1.DT?.net || 0) - (bilanN1.BT?.net || 0));

  const detailsByNote: Record<string, Record<string, any>> = {
    'Note 1': {
      entete: 'Dettes garanties par des sûretés réelles et engagements financiers',
      lignes: [
        rowPair('Emprunts obligataires convertibles (161)', ['161'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Autres emprunts obligataires (1618)', ['1618'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Emprunts et dettes auprès des établissements de crédit (162)', ['162'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Autres dettes financières (163..168, 18)', ['163', '164', '165', '166', '167', '168', '18'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dettes de location-acquisition (17)', ['17'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Fournisseurs et comptes rattachés (40)', ['40'], 'CREDIT_MINUS_DEBIT', ['409']),
        rowPair('Personnel (42)', ['42'], 'CREDIT_ONLY'),
        rowPair('Sécurité sociale et organismes sociaux (43)', ['43'], 'CREDIT_ONLY'),
        rowPair('Etat (44)', ['44'], 'CREDIT_ONLY'),
      ],
    },
    'Note 2': {
      declarationConformite: `Les états financiers de l'entité ${entite.nom} sont établis conformément au Système Comptable OHADA Révisé (AUDCIF).`,
      reglesMethodes:
        `Coût historique, séparation des exercices, permanence des méthodes, prudence. Durée de l'exercice : ${entite.dureeMois} mois.` +
        (extras.infosFiscales?.regimeLibelle ? ` Régime fiscal : ${extras.infosFiscales.regimeLibelle}.` : '') +
        (extras.infosFiscales?.secteurActivite ? ` Secteur : ${extras.infosFiscales.secteurActivite}.` : ''),
      derogations: 'Aucune dérogation aux postulats et conventions comptables SYSCOHADA.',
      infosComplementaires: extras.infosFiscales || {},
    },
    'Note 3A': {
      lignes: ['AE', 'AF', 'AG', 'AH', 'AJ', 'AK', 'AL', 'AM', 'AN', 'AP', 'AR', 'AS'].map((ref) => ({
        ref,
        libelle: (BILAN_ACTIF_MAPPINGS.find((m) => m.ref === ref)?.libelle || ref),
        ouverture: bilanN1[ref]?.brut || 0,
        acquisitions: Math.max(0, r2((bilanN[ref]?.brut || 0) - (bilanN1[ref]?.brut || 0))),
        cessions: Math.max(0, r2((bilanN1[ref]?.brut || 0) - (bilanN[ref]?.brut || 0))),
        cloture: bilanN[ref]?.brut || 0,
      })),
      totalCloture: bilanN.AZ?.brut || 0,
      immobilisationsDetail: extras.immobilisationsDetail || null,
    },
    'Note 3C': {
      lignes: ['AE', 'AF', 'AG', 'AH', 'AJ', 'AK', 'AL', 'AM', 'AN'].map((ref) => ({
        ref,
        libelle: BILAN_ACTIF_MAPPINGS.find((m) => m.ref === ref)?.libelle || ref,
        ouverture: bilanN1[ref]?.amort || 0,
        dotations: Math.max(0, r2((bilanN[ref]?.amort || 0) - (bilanN1[ref]?.amort || 0))),
        diminutions: Math.max(0, r2((bilanN1[ref]?.amort || 0) - (bilanN[ref]?.amort || 0))),
        cloture: bilanN[ref]?.amort || 0,
      })),
      totalCloture: r2((bilanN.AD?.amort || 0) + (bilanN.AI?.amort || 0)),
    },
    'Note 3D': {
      lignes: [
        { libelle: 'Immobilisations incorporelles (21)', vnc: Math.abs(sumMatching(balanceN, ['811'], undefined, 'DEBIT_MINUS_CREDIT')), prixCession: Math.abs(sumMatching(balanceN, ['821'], undefined, 'CREDIT_MINUS_DEBIT')) },
        { libelle: 'Immobilisations corporelles (22..24)', vnc: Math.abs(sumMatching(balanceN, ['812'], undefined, 'DEBIT_MINUS_CREDIT')), prixCession: Math.abs(sumMatching(balanceN, ['822'], undefined, 'CREDIT_MINUS_DEBIT')) },
        { libelle: 'Immobilisations financières (26..27)', vnc: Math.abs(sumMatching(balanceN, ['816'], undefined, 'DEBIT_MINUS_CREDIT')), prixCession: Math.abs(sumMatching(balanceN, ['826'], undefined, 'CREDIT_MINUS_DEBIT')) },
      ].map((l) => ({ ...l, plusMoinsValue: r2(l.prixCession - l.vnc) })),
    },
    'Note 4': {
      lignes: [
        rowPair('Titres de participation (26)', ['26']),
        rowPair('Prêts et créances (271, 274)', ['271', '274']),
        rowPair('Prêts au personnel (272)', ['272']),
        rowPair('Créances sur l’Etat (273)', ['273']),
        rowPair('Titres immobilisés (274)', ['274']),
        rowPair('Dépôts et cautionnements (275)', ['275']),
        rowPair('Intérêts courus (276)', ['276']),
      ],
      totalNetN: bilanN.AQ?.net || 0,
      totalNetN1: bilanN1.AQ?.net || 0,
    },
    'Note 5': {
      actifHao: [
        rowPair('Créances sur cessions d’immobilisations (485)', ['485']),
        rowPair('Autres créances HAO (488)', ['488']),
        rowPair('Dépréciations des créances HAO (498)', ['498'], 'CREDIT_MINUS_DEBIT'),
      ],
      dettesHao: [
        rowPair('Fournisseurs d’investissements (481)', ['481'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Fournisseurs d’investissements effets à payer (482)', ['482'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Autres dettes HAO (484, 4998)', ['484', '4998'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 6': {
      lignes: [
        rowPair('Marchandises (31)', ['31']),
        rowPair('Matières premières et fournitures liées (32)', ['32']),
        rowPair('Autres approvisionnements (33)', ['33']),
        rowPair('Produits en cours (34)', ['34']),
        rowPair('Services en cours (35)', ['35']),
        rowPair('Produits finis (36)', ['36']),
        rowPair('Produits intermédiaires et résiduels (37)', ['37']),
        rowPair('Stocks en cours de route, en consignation (38)', ['38']),
        rowPair('Dépréciations des stocks (39)', ['39'], 'CREDIT_MINUS_DEBIT'),
      ],
      totalNetN: bilanN.BB?.net || 0,
      totalNetN1: bilanN1.BB?.net || 0,
      inventaireStock: extras.inventaireStock || null,
    },
    'Note 7': {
      lignes: [
        rowPair('Clients (hors réserves de propriété Groupe) (411)', ['411']),
        rowPair('Clients effets à recevoir (412)', ['412']),
        rowPair('Clients douteux ou litigieux (416)', ['416']),
        rowPair('Clients produits à recevoir (418)', ['418']),
        rowPair('Dépréciations des comptes clients (491)', ['491'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Clients avances reçues (419)', ['419'], 'CREDIT_MINUS_DEBIT'),
      ],
      totalNetN: bilanN.BI?.net || 0,
      totalNetN1: bilanN1.BI?.net || 0,
      echeances: extras.echeancesClients || null,
    },
    'Note 8': {
      lignes: [
        rowPair('Personnel (42)', ['42'], 'DEBIT_ONLY'),
        rowPair('Organismes sociaux (43)', ['43'], 'DEBIT_ONLY'),
        rowPair('Etat et collectivités publiques (44)', ['44'], 'DEBIT_ONLY'),
        rowPair('Organismes internationaux (45)', ['45'], 'DEBIT_ONLY'),
        rowPair('Apporteurs, associés et groupe (46)', ['46'], 'DEBIT_ONLY'),
        rowPair('Autres débiteurs divers (47 sauf 478/479)', ['47'], 'DEBIT_ONLY', ['478', '479']),
      ],
      totalNetN: bilanN.BJ?.net || 0,
      totalNetN1: bilanN1.BJ?.net || 0,
    },
    'Note 9': {
      lignes: [
        rowPair('Titres du Trésor et bons de caisse (501)', ['501']),
        rowPair('Actions (502)', ['502']),
        rowPair('Obligations (503)', ['503']),
        rowPair('Autres titres de placement (504..508)', ['504', '505', '506', '508']),
        rowPair('Dépréciations des titres (590)', ['590'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 10': {
      lignes: [
        rowPair('Effets à encaisser (511)', ['511']),
        rowPair('Effets à l’encaissement (512)', ['512']),
        rowPair('Chèques à encaisser (513)', ['513']),
        rowPair('Chèques à l’encaissement (514)', ['514']),
        rowPair('Cartes de crédit à encaisser (515)', ['515']),
        rowPair('Autres valeurs à encaisser (518)', ['518']),
        rowPair('Dépréciations des valeurs à encaisser (591)', ['591'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 11': {
      lignes: [
        rowPair('Banques locales (521)', ['521'], 'DEBIT_ONLY'),
        rowPair('Banques autres états région (522)', ['522'], 'DEBIT_ONLY'),
        rowPair('Banques dépôts à terme (523/524)', ['523', '524'], 'DEBIT_ONLY'),
        rowPair('Chèques postaux (531)', ['531'], 'DEBIT_ONLY'),
        rowPair('Caisse (57)', ['57'], 'DEBIT_ONLY'),
        rowPair('Monnaie électronique / mobile money (55)', ['55'], 'DEBIT_ONLY'),
        rowPair('Régies d’avances et virements accréditifs (58)', ['58'], 'DEBIT_ONLY'),
      ],
      rapprochementBancaire: extras.rapprochementBancaire || null,
    },
    'Note 12': {
      lignes: [
        rowPair('Ecarts de conversion - Actif (478)', ['478']),
        rowPair('Ecarts de conversion - Passif (479)', ['479'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Transferts de charges d’exploitation (781)', ['781'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Transferts de charges financières (787)', ['787'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 13': {
      lignes: [
        rowPair('Capital social (101..104)', ['101', '102', '103', '104'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Apporteurs capital non appelé (109)', ['109']),
      ],
      totalCapitalNet: r2((bilanN.CA?.net || 0) + (bilanN.CB?.net || 0)),
    },
    'Note 14': {
      lignes: [
        rowPair('Primes d’émission / fusion / apport (105)', ['105'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Réserves indisponibles (111, 112, 113)', ['111', '112', '113'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Réserves libres (118)', ['118'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Report à nouveau (12)', ['12'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 15A': {
      lignes: [
        rowPair('Subventions d’investissement (14)', ['14'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Provisions réglementées et fonds assimilés (15)', ['15'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 16A': {
      lignes: [
        rowPair('Emprunts obligataires (161)', ['161'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Emprunts et dettes auprès des établissements de crédit (162)', ['162'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dépôts et cautionnements reçus (165)', ['165'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dettes de location-acquisition (17)', ['17'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Provisions pour risques et charges (19)', ['19'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 16C': {
      lignes: [
        rowPair('Provisions / litiges éventuels (191)', ['191'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 17': {
      lignes: [
        rowPair('Fournisseurs, dettes en compte hors groupe (401)', ['401'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Fournisseurs, effets à payer (402)', ['402'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Fournisseurs, factures non parvenues (408)', ['408'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Fournisseurs, avances et acomptes versés (409)', ['409']),
      ],
      echeances: extras.echeancesFournisseurs || null,
    },
    'Note 18': {
      lignes: [
        rowPair('Personnel rémunérations dues (422)', ['422'], 'CREDIT_ONLY'),
        rowPair('Autres comptes de personnel (42 sauf 422)', ['42'], 'CREDIT_ONLY', ['422']),
        rowPair('Sécurité sociale & caisses retraite (43)', ['43'], 'CREDIT_ONLY'),
        rowPair('Etat, impôts sur les bénéfices (441)', ['441'], 'CREDIT_ONLY'),
        rowPair('Etat, TVA (443, 444)', ['443', '444'], 'CREDIT_ONLY'),
        rowPair('Etat, impôts retenus à la source & autres (447, 442, 448)', ['442', '447', '448'], 'CREDIT_ONLY'),
      ],
    },
    'Note 19': {
      lignes: [
        rowPair('Associés comptes courants & dividendes (46)', ['46'], 'CREDIT_ONLY'),
        rowPair('Créditeurs divers (47 sauf 478/479)', ['47'], 'CREDIT_ONLY', ['478', '479']),
        rowPair('Provisions pour risques à court terme (499, 599)', ['499', '599'], 'CREDIT_MINUS_DEBIT', ['4998']),
      ],
    },
    'Note 20': {
      lignes: [
        rowPair('Banques crédits d’escompte (564, 565)', ['564', '565'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Banques soldes créditeurs & découverts (52, 53, 561, 566)', ['52', '53', '561', '566'], 'CREDIT_ONLY'),
      ],
    },
    'Note 21': {
      lignes: [
        rowPair('Ventes de marchandises (701)', ['701'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Ventes de produits fabriqués (702..704)', ['702', '703', '704'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Travaux et services vendus (705, 706)', ['705', '706'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Produits accessoires (707)', ['707'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Production immobilisée (72)', ['72'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Subventions d’exploitation (71)', ['71'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Autres produits (75)', ['75'], 'CREDIT_MINUS_DEBIT'),
      ],
      chiffreAffairesN: resN.XB || 0,
      chiffreAffairesN1: resN1.XB || 0,
    },
    'Note 22': {
      lignes: [
        rowPair('Achats de marchandises (601)', ['601']),
        rowPair('Achats de matières premières et fournitures liées (602)', ['602']),
        rowPair('Achats stockés de matières & fournitures consommables (604)', ['604']),
        rowPair('Autres achats (605, 608)', ['605', '608']),
      ],
    },
    'Note 23': {
      lignes: [
        rowPair('Transports sur ventes (612)', ['612']),
        rowPair('Transports pour le compte de tiers (613)', ['613']),
        rowPair('Transports du personnel (614)', ['614']),
        rowPair('Transports de plis & autres (616, 618, 611)', ['611', '616', '618']),
      ],
    },
    'Note 24': {
      lignes: [
        rowPair('Sous-traitance générale (621)', ['621']),
        rowPair('Locations et charges locatives (622)', ['622']),
        rowPair('Redevances de location-acquisition (623)', ['623']),
        rowPair('Entretien, réparations et maintenance (624)', ['624']),
        rowPair('Primes d’assurance (625)', ['625']),
        rowPair('Publicité, publications, télécommunications (627, 628)', ['627', '628']),
        rowPair('Frais bancaires & honoraires (631, 632)', ['631', '632']),
        rowPair('Autres charges externes (626, 633..638)', ['626', '633', '634', '635', '637', '638']),
      ],
    },
    'Note 25': {
      lignes: [
        rowPair('Impôts et taxes directs (641)', ['641']),
        rowPair('Impôts et taxes indirects (645)', ['645']),
        rowPair('Droits d’enregistrement (646)', ['646']),
        rowPair('Pénalités et amendes fiscales (647)', ['647']),
        rowPair('Autres impôts et taxes (648)', ['648']),
      ],
    },
    'Note 26': {
      lignes: [
        rowPair('Pertes sur créances clients (651)', ['651']),
        rowPair('Quotes-parts et valeurs comptables cessions courantes (652, 654)', ['652', '654']),
        rowPair('Autres charges diverses & provisions CT (658, 659)', ['658', '659']),
      ],
    },
    'Note 27A': {
      lignes: [
        rowPair('Rémunérations directes versées au personnel (661, 662)', ['661', '662']),
        rowPair('Indemnités forfaitaires (663)', ['663']),
        rowPair('Charges sociales (664)', ['664']),
        rowPair('Rémunération personnel extérieur & autres (667, 668)', ['667', '668']),
      ],
    },
    'Note 27B': {
      effectifTotal: rh?.totalEmployes || 0,
      nationauxH: rh?.nationauxH || 0,
      nationauxF: rh?.nationauxF || 0,
      ohadaH: rh?.ohadaH || 0,
      ohadaF: rh?.ohadaF || 0,
      horsOhadaH: rh?.horsOhadaH || 0,
      horsOhadaF: rh?.horsOhadaF || 0,
      masseSalariale: rh?.masseSalarialeAnnuelle || Math.abs(resN.RK || 0),
      parCategorie: rh?.parCategorie || null,
    },
    'Note 28': {
      lignes: [
        rowPair('Provisions réglementées (15)', ['15'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Provisions financières pour risques et charges (19)', ['19'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dépréciations des immobilisations (29)', ['29'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dépréciations des stocks (39)', ['39'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dépréciations clients & tiers (49)', ['49'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Dépréciations comptes de trésorerie (59)', ['59'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 29': {
      fraisFinanciers: [
        rowPair('Intérêts des emprunts (671)', ['671']),
        rowPair('Escomptes, pertes de change & autres frais financiers (672..679)', ['672', '673', '674', '675', '676', '677', '678', '679']),
      ],
      revenusFinanciers: [
        rowPair('Intérêts de prêts & revenus de participations (771, 772)', ['771', '772'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Gains de change, escomptes & autres (773..779)', ['773', '774', '776', '777', '778', '779'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 30': {
      chargesHao: [
        rowPair('Valeurs comptables des cessions d’immobilisations (81)', ['81']),
        rowPair('Charges HAO constatées & dotations HAO (83, 85)', ['83', '85']),
        rowPair('Participation des travailleurs (87)', ['87']),
      ],
      produitsHao: [
        rowPair('Produits des cessions d’immobilisations (82)', ['82'], 'CREDIT_MINUS_DEBIT'),
        rowPair('Produits HAO constatés & subventions d’équilibre (84, 86, 88)', ['84', '86', '88'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 31': {
      lignes: [
        { libelle: 'Capital', anneeN: bilanN.CA?.net || 0, anneeN1: bilanN1.CA?.net || 0, n2: extras.historiqueExercices?.[0]?.capital || 0, n3: extras.historiqueExercices?.[1]?.capital || 0, n4: extras.historiqueExercices?.[2]?.capital || 0 },
        { libelle: "Chiffre d'affaires hors taxe", anneeN: resN.XB || 0, anneeN1: resN1.XB || 0, n2: extras.historiqueExercices?.[0]?.chiffreAffaires || 0, n3: extras.historiqueExercices?.[1]?.chiffreAffaires || 0, n4: extras.historiqueExercices?.[2]?.chiffreAffaires || 0 },
        { libelle: 'Résultat des activités ordinaires (RAO)', anneeN: resN.XG || 0, anneeN1: resN1.XG || 0, n2: extras.historiqueExercices?.[0]?.rao || 0, n3: extras.historiqueExercices?.[1]?.rao || 0, n4: extras.historiqueExercices?.[2]?.rao || 0 },
        { libelle: 'Participation des travailleurs', anneeN: Math.abs(resN.RQ || 0), anneeN1: Math.abs(resN1.RQ || 0), n2: extras.historiqueExercices?.[0]?.participation || 0, n3: extras.historiqueExercices?.[1]?.participation || 0, n4: extras.historiqueExercices?.[2]?.participation || 0 },
        { libelle: 'Impôt sur le résultat', anneeN: Math.abs(resN.RS || 0), anneeN1: Math.abs(resN1.RS || 0), n2: extras.historiqueExercices?.[0]?.impot || 0, n3: extras.historiqueExercices?.[1]?.impot || 0, n4: extras.historiqueExercices?.[2]?.impot || 0 },
        { libelle: 'Résultat net', anneeN: resN.XI || 0, anneeN1: resN1.XI || 0, n2: extras.historiqueExercices?.[0]?.resultatNet || 0, n3: extras.historiqueExercices?.[1]?.resultatNet || 0, n4: extras.historiqueExercices?.[2]?.resultatNet || 0 },
        { libelle: 'Effectif moyen des travailleurs', anneeN: rh?.totalEmployes || 0, anneeN1: 0, n2: 0, n3: 0, n4: 0 },
        { libelle: 'Masse salariale distribuée (661..663)', anneeN: Math.abs(sumMatching(balanceN, ['661', '662', '663'])), anneeN1: Math.abs(sumMatching(balanceN1, ['661', '662', '663'])), n2: extras.historiqueExercices?.[0]?.masseSalariale || 0, n3: extras.historiqueExercices?.[1]?.masseSalariale || 0, n4: extras.historiqueExercices?.[2]?.masseSalariale || 0 },
        { libelle: 'Avantages sociaux versés (664, 668)', anneeN: Math.abs(sumMatching(balanceN, ['664', '668'])), anneeN1: Math.abs(sumMatching(balanceN1, ['664', '668'])), n2: extras.historiqueExercices?.[0]?.avantagesSociaux || 0, n3: extras.historiqueExercices?.[1]?.avantagesSociaux || 0, n4: extras.historiqueExercices?.[2]?.avantagesSociaux || 0 },
      ],
    },
    'Note 32': {
      lignes: [
        rowPair('Production vendue / immobilisée / stockée (702..704, 72, 73)', ['702', '703', '704', '72', '73'], 'CREDIT_MINUS_DEBIT'),
      ],
    },
    'Note 33': {
      lignes: [
        rowPair('Achats de matières premières & fournitures liées (602)', ['602']),
      ],
    },
    'Note 34': {
      indicateurs: [
        { libelle: "Chiffre d'affaires (XB)", anneeN: resN.XB || 0, anneeN1: resN1.XB || 0, variationPct: pctVar(resN.XB || 0, resN1.XB || 0) },
        { libelle: 'Marge commerciale (XA)', anneeN: resN.XA || 0, anneeN1: resN1.XA || 0, variationPct: pctVar(resN.XA || 0, resN1.XA || 0) },
        { libelle: 'Valeur ajoutée (XC)', anneeN: resN.XC || 0, anneeN1: resN1.XC || 0, variationPct: pctVar(resN.XC || 0, resN1.XC || 0) },
        { libelle: "Excédent Brut d'Exploitation (XD)", anneeN: resN.XD || 0, anneeN1: resN1.XD || 0, variationPct: pctVar(resN.XD || 0, resN1.XD || 0) },
        { libelle: "Résultat d'Exploitation (XE)", anneeN: resN.XE || 0, anneeN1: resN1.XE || 0, variationPct: pctVar(resN.XE || 0, resN1.XE || 0) },
        { libelle: 'Résultat Net (XI)', anneeN: resN.XI || 0, anneeN1: resN1.XI || 0, variationPct: pctVar(resN.XI || 0, resN1.XI || 0) },
        { libelle: "Capacité d'Autofinancement Globale (CAFG)", anneeN: cafgN, anneeN1: tftN.FA_N1 || 0, variationPct: null },
        { libelle: 'Fonds de Roulement (FR = DF - AZ)', anneeN: fondsRoulementN, anneeN1: fondsRoulementN1, variationPct: pctVar(fondsRoulementN, fondsRoulementN1) },
        { libelle: 'Besoin en Fonds de Roulement (BFG)', anneeN: bfgN, anneeN1: bfgN1, variationPct: pctVar(bfgN, bfgN1) },
        { libelle: 'Trésorerie Nette (TN = FR - BFG)', anneeN: tresoNetteN, anneeN1: tresoNetteN1, variationPct: pctVar(tresoNetteN, tresoNetteN1) },
        { libelle: 'Endettement Financier Net', anneeN: endettementNetN, anneeN1: endettementNetN1, variationPct: pctVar(endettementNetN, endettementNetN1) },
      ],
    },
    'Note 36': {
      formeJuridique: '02 - SARL / Société commerciale OHADA',
      regimeFiscal: extras.infosFiscales?.regimeLibelle || '1 - Réel normal',
      regimeCode: extras.infosFiscales?.regimeCode || 'REEL_NORMAL',
      paysCode: entite.paysCode === 'BJ' ? '01 - Bénin' : entite.paysCode,
    },
  };

  const listeNotes: NoteListeStatus[] = NOTES_SN_LIST.map((n) => {
    const applicable =
      n.numeroNote === 'Note 35'
        ? note35Applicable
        : Boolean(n.alwaysApplicable || hasPrefixActivity(n.accountPrefixes));
    return {
      numeroNote: n.numeroNote,
      libelleNote: n.libelleNote,
      row: n.row,
      applicable,
    };
  });

  const notesAnnexes: NoteAnnexeComputed[] = listeNotes.map((st) => ({
    numeroNote: st.numeroNote,
    libelleNote: st.libelleNote,
    applicable: st.applicable,
    contenuJson: {
      applicable: st.applicable,
      exercice: entite.anneeN,
      ...(detailsByNote[st.numeroNote] || { resume: st.applicable ? 'Postes renseignés selon balance.' : 'Néant sur l’exercice.' }),
    },
  }));

  return { listeNotes, notesAnnexes };
}

export function computeSMT(
  entite: EntiteMetadata,
  balanceN: BalanceAccountItem[],
  balanceN1: BalanceAccountItem[],
  extras: ExtraNotesData = {},
): {
  smtData: SmtComputedData;
  listeNotes: NoteListeStatus[];
  notesAnnexes: NoteAnnexeComputed[];
} {
  // Recettes SMT
  const recVentesN = Math.max(0, sumMatching(balanceN, ['70'], undefined, 'CREDIT_MINUS_DEBIT'));
  const recVentesN1 = Math.max(0, sumMatching(balanceN1, ['70'], undefined, 'CREDIT_MINUS_DEBIT'));
  const recAutresN = Math.max(0, sumMatching(balanceN, ['71', '75', '77', '84', '88'], undefined, 'CREDIT_MINUS_DEBIT'));
  const recAutresN1 = Math.max(0, sumMatching(balanceN1, ['71', '75', '77', '84', '88'], undefined, 'CREDIT_MINUS_DEBIT'));
  const totalRecettesN = r2(recVentesN + recAutresN);
  const totalRecettesN1 = r2(recVentesN1 + recAutresN1);

  // Dépenses SMT
  const depAchatsN = Math.max(0, sumMatching(balanceN, ['601', '602', '604', '605', '608']));
  const depAchatsN1 = Math.max(0, sumMatching(balanceN1, ['601', '602', '604', '605', '608']));
  const depLoyersN = Math.max(0, sumMatching(balanceN, ['622']));
  const depLoyersN1 = Math.max(0, sumMatching(balanceN1, ['622']));
  const depSalairesN = Math.max(0, sumMatching(balanceN, ['66']));
  const depSalairesN1 = Math.max(0, sumMatching(balanceN1, ['66']));
  const depImpotsN = Math.max(0, sumMatching(balanceN, ['64', '89']));
  const depImpotsN1 = Math.max(0, sumMatching(balanceN1, ['64', '89']));
  const depInteretsN = Math.max(0, sumMatching(balanceN, ['67']));
  const depInteretsN1 = Math.max(0, sumMatching(balanceN1, ['67']));
  const depAutresN = Math.max(0, sumMatching(balanceN, ['61', '62', '63', '65', '83'], ['622']));
  const depAutresN1 = Math.max(0, sumMatching(balanceN1, ['61', '62', '63', '65', '83'], ['622']));

  const totalDepensesN = r2(depAchatsN + depLoyersN + depSalairesN + depImpotsN + depInteretsN + depAutresN);
  const totalDepensesN1 = r2(depAchatsN1 + depLoyersN1 + depSalairesN1 + depImpotsN1 + depInteretsN1 + depAutresN1);
  const soldeC_N = r2(totalRecettesN - totalDepensesN);
  const soldeC_N1 = r2(totalRecettesN1 - totalDepensesN1);

  // Variations stocks / créances / dettes & amortissements (EF-064)
  const stockN = r2(sumMatching(balanceN, ['31', '32', '33', '34', '35', '36', '37', '38']) - sumMatching(balanceN, ['39'], undefined, 'CREDIT_MINUS_DEBIT'));
  const stockN1 = r2(sumMatching(balanceN1, ['31', '32', '33', '34', '35', '36', '37', '38']) - sumMatching(balanceN1, ['39'], undefined, 'CREDIT_MINUS_DEBIT'));
  const creancesN = r2(
    sumMatching(balanceN, ['41'], ['419']) +
      sumMatching(balanceN, ['409']) +
      sumMatching(balanceN, ['42', '43', '44', '45', '46', '47'], ['478', '479'], 'DEBIT_ONLY') -
      sumMatching(balanceN, ['490', '491', '492', '493', '494', '495', '496', '497'], undefined, 'CREDIT_MINUS_DEBIT'),
  );
  const creancesN1 = r2(
    sumMatching(balanceN1, ['41'], ['419']) +
      sumMatching(balanceN1, ['409']) +
      sumMatching(balanceN1, ['42', '43', '44', '45', '46', '47'], ['478', '479'], 'DEBIT_ONLY') -
      sumMatching(balanceN1, ['490', '491', '492', '493', '494', '495', '496', '497'], undefined, 'CREDIT_MINUS_DEBIT'),
  );
  const dettesN = r2(
    sumMatching(balanceN, ['40'], ['409'], 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN, ['419'], undefined, 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN, ['42', '43', '44', '45', '46', '47'], ['478', '479'], 'CREDIT_ONLY'),
  );
  const dettesN1 = r2(
    sumMatching(balanceN1, ['40'], ['409'], 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN1, ['419'], undefined, 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN1, ['42', '43', '44', '45', '46', '47'], ['478', '479'], 'CREDIT_ONLY'),
  );

  // Variation des stocks (603x si comptabilisée ou ΔStocks)
  const varStock603N = sumMatching(balanceN, ['603'], undefined, 'CREDIT_MINUS_DEBIT');
  const varStocksN = Math.abs(varStock603N) > 0.01 ? r2(varStock603N) : r2(-(stockN - stockN1));
  const varStocksN1 = sumMatching(balanceN1, ['603'], undefined, 'CREDIT_MINUS_DEBIT');
  const varCreancesN = r2(-(creancesN - creancesN1));
  const varDettesN = r2(dettesN - dettesN1);
  const amortN = Math.max(0, sumMatching(balanceN, ['681', '691']));
  const amortN1 = Math.max(0, sumMatching(balanceN1, ['681', '691']));

  // Résultat net SMT (en prenant en compte solde C + variations + dotations, réconcilié sur la balance)
  const resultatG_N = r2(
    sumMatching(balanceN, ['7'], undefined, 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN, ['82', '84', '86', '88'], undefined, 'CREDIT_MINUS_DEBIT') -
      sumMatching(balanceN, ['6'], undefined, 'DEBIT_MINUS_CREDIT') -
      sumMatching(balanceN, ['81', '83', '85', '87', '89'], undefined, 'DEBIT_MINUS_CREDIT'),
  );
  const resultatG_N1 = r2(
    sumMatching(balanceN1, ['7'], undefined, 'CREDIT_MINUS_DEBIT') +
      sumMatching(balanceN1, ['82', '84', '86', '88'], undefined, 'CREDIT_MINUS_DEBIT') -
      sumMatching(balanceN1, ['6'], undefined, 'DEBIT_MINUS_CREDIT') -
      sumMatching(balanceN1, ['81', '83', '85', '87', '89'], undefined, 'DEBIT_MINUS_CREDIT'),
  );

  // Bilan SMT Actif
  const immoNetN = r2(
    sumMatching(balanceN, ['21', '22', '23', '24', '25', '26', '27']) -
      sumMatching(balanceN, ['28', '29'], undefined, 'CREDIT_MINUS_DEBIT'),
  );
  const immoNetN1 = r2(
    sumMatching(balanceN1, ['21', '22', '23', '24', '25', '26', '27']) -
      sumMatching(balanceN1, ['28', '29'], undefined, 'CREDIT_MINUS_DEBIT'),
  );
  const caisseN = sumMatching(balanceN, ['57']);
  const caisseN1 = sumMatching(balanceN1, ['57']);
  const banqueN = sumMatching(balanceN, ['52', '53', '54', '55', '58']);
  const banqueN1 = sumMatching(balanceN1, ['52', '53', '54', '55', '58']);

  // Si banque est négative en SMT, modèle officiel écrit "Banque (en + ou en -)" à l'Actif
  const totalActifN = r2(immoNetN + stockN + creancesN + caisseN + banqueN);
  const totalActifN1 = r2(immoNetN1 + stockN1 + creancesN1 + caisseN1 + banqueN1);

  // Bilan SMT Passif
  const compteExploitantN = sumMatching(balanceN, ['10', '11', '12', '14', '15'], undefined, 'CREDIT_MINUS_DEBIT');
  const compteExploitantN1 = sumMatching(balanceN1, ['10', '11', '12', '14', '15'], undefined, 'CREDIT_MINUS_DEBIT');
  const resultatPassifN = r2(sumMatching(balanceN, ['13'], undefined, 'CREDIT_MINUS_DEBIT') + resultatG_N);
  const resultatPassifN1 = r2(sumMatching(balanceN1, ['13'], undefined, 'CREDIT_MINUS_DEBIT') + resultatG_N1);
  const empruntsN = sumMatching(balanceN, ['16', '17', '19'], undefined, 'CREDIT_MINUS_DEBIT');
  const empruntsN1 = sumMatching(balanceN1, ['16', '17', '19'], undefined, 'CREDIT_MINUS_DEBIT');
  const totalPassifN = r2(compteExploitantN + resultatPassifN + empruntsN + dettesN);
  const totalPassifN1 = r2(compteExploitantN1 + resultatPassifN1 + empruntsN1 + dettesN1);

  const smtData: SmtComputedData = {
    bilan: {
      actif: [
        { code: 'IMMO', row: 10, libelle: 'Immobilisations', noteRef: '1', netN: immoNetN, netN1: immoNetN1 },
        { code: 'STK', row: 11, libelle: 'Stocks', noteRef: '2', netN: stockN, netN1: stockN1 },
        { code: 'CLI', row: 12, libelle: 'Clients et débiteurs divers', noteRef: '3', netN: creancesN, netN1: creancesN1 },
        { code: 'CAI', row: 13, libelle: 'Caisse', netN: caisseN, netN1: caisseN1 },
        { code: 'BNQ', row: 14, libelle: 'Banque (en + ou en -)', netN: banqueN, netN1: banqueN1 },
        { code: 'TOT_A', row: 15, libelle: 'Total actif', isTotal: true, netN: totalActifN, netN1: totalActifN1 },
      ],
      passif: [
        { code: 'EXP', row: 10, libelle: 'Compte exploitant', netN: compteExploitantN, netN1: compteExploitantN1 },
        { code: 'RES', row: 11, libelle: "Résultat de l'exercice", netN: resultatPassifN, netN1: resultatPassifN1 },
        { code: 'EMP', row: 12, libelle: 'Emprunts', netN: empruntsN, netN1: empruntsN1 },
        { code: 'FRN', row: 13, libelle: 'Fournisseurs et créditeurs divers', noteRef: '3', netN: dettesN, netN1: dettesN1 },
        { code: 'TOT_P', row: 15, libelle: 'Total passif', isTotal: true, netN: totalPassifN, netN1: totalPassifN1 },
      ],
      totalActifN,
      totalActifN1,
      totalPassifN,
      totalPassifN1,
    },
    resultat: {
      lignes: [
        { code: 'R_VENTES', row: 10, libelle: 'Recettes sur ventes ou prestations de services', noteRef: '4', montantN: recVentesN, montantN1: recVentesN1 },
        { code: 'R_AUTRES', row: 11, libelle: 'Autres recettes sur activités', noteRef: '4', montantN: recAutresN, montantN1: recAutresN1 },
        { code: 'A', row: 12, libelle: 'TOTAL DES RECETTES SUR PRODUITS', noteRef: 'A', isTotal: true, montantN: totalRecettesN, montantN1: totalRecettesN1 },
        { code: 'D_ACHATS', row: 13, libelle: 'Dépenses sur achats', noteRef: '4', montantN: depAchatsN, montantN1: depAchatsN1 },
        { code: 'D_LOYERS', row: 14, libelle: 'Dépenses sur loyers', noteRef: '4', montantN: depLoyersN, montantN1: depLoyersN1 },
        { code: 'D_SALAIRES', row: 15, libelle: 'Dépenses sur salaires', noteRef: '4', montantN: depSalairesN, montantN1: depSalairesN1 },
        { code: 'D_IMPOTS', row: 16, libelle: 'Dépenses sur impôts et taxes', noteRef: '4', montantN: depImpotsN, montantN1: depImpotsN1 },
        { code: 'D_INTERETS', row: 17, libelle: "Charges d'intérêts", montantN: depInteretsN, montantN1: depInteretsN1 },
        { code: 'D_AUTRES', row: 18, libelle: 'Autres dépenses sur activités', noteRef: '4', montantN: depAutresN, montantN1: depAutresN1 },
        { code: 'B', row: 19, libelle: 'TOTAL DEPENSES SUR CHARGES', noteRef: 'B', isTotal: true, montantN: totalDepensesN, montantN1: totalDepensesN1 },
        { code: 'C', row: 20, libelle: 'SOLDE : EXCEDENT (+) ou INSUFFISANCE (-) DE RECETTES (C = A - B)', noteRef: 'C', isTotal: true, montantN: soldeC_N, montantN1: soldeC_N1 },
        { code: 'VAR_STK', row: 22, libelle: '- Variations des stocks N/N-1', noteRef: '2', montantN: varStocksN, montantN1: varStocksN1 },
        { code: 'VAR_CRE', row: 23, libelle: '- Variations des créances N/N-1', noteRef: '3', montantN: varCreancesN, montantN1: 0 },
        { code: 'VAR_DET', row: 24, libelle: "+ Variations des dettes d'exploitation N/N-1", noteRef: '3', montantN: varDettesN, montantN1: 0 },
        { code: 'F', row: 26, libelle: 'DOTATIONS AMORTISSEMENTS', noteRef: 'F', montantN: amortN, montantN1: amortN1 },
        { code: 'G', row: 28, libelle: 'RESULTAT EXERCICE (G = C - D + E - F)', noteRef: 'G', isTotal: true, montantN: resultatG_N, montantN1: resultatG_N1 },
      ],
      totalRecettesN,
      totalRecettesN1,
      totalDepensesN,
      totalDepensesN1,
      soldeRecettesDepensesN: soldeC_N,
      soldeRecettesDepensesN1: soldeC_N1,
      resultatExerciceN: resultatG_N,
      resultatExerciceN1: resultatG_N1,
    },
    note1Materiel: balanceN
      .filter((a) => matchAccountPrefixes(a.numero, ['21', '22', '23', '24', '275']))
      .slice(0, 12)
      .map((a) => ({
        date: entite.exerciceClos,
        designation: `${a.numero} - ${a.intitule}`,
        montant: r2(a.soldeDebiteur - a.soldeCrediteur),
      })),
    note2Stocks: {
      lignes:
        extras.stockItems && extras.stockItems.length > 0
          ? extras.stockItems.slice(0, 12)
          : balanceN
              .filter((a) => matchAccountPrefixes(a.numero, ['31', '32', '33', '34', '35', '36', '37', '38']))
              .slice(0, 12)
              .map((a) => ({
                reference: a.numero,
                designation: a.intitule,
                quantite: 1,
                prixUnitaire: r2(a.soldeDebiteur - a.soldeCrediteur),
                montant: r2(a.soldeDebiteur - a.soldeCrediteur),
              })),
      stockFinal: stockN,
      stockInitial: stockN1,
    },
    note3CreancesDettes: {
      creances: [
        { date: entite.exerciceClos, nom: 'Clients et débiteurs divers (Comptes 41..47)', montantFin: creancesN, montantDebut: creancesN1, variationPct: pctVar(creancesN, creancesN1) },
      ],
      dettes: [
        { date: entite.exerciceClos, nom: 'Fournisseurs et créditeurs divers (Comptes 40, 42..47)', montantFin: dettesN, montantDebut: dettesN1, variationPct: pctVar(dettesN, dettesN1) },
      ],
      totalCreancesFin: creancesN,
      totalCreancesDebut: creancesN1,
      totalDettesFin: dettesN,
      totalDettesDebut: dettesN1,
    },
    note4Tresorerie: {
      reportANouveau: r2(caisseN1 + banqueN1),
      lignes: (extras.tresorerieJournalLines || []).slice(0, 11).map((l, idx, arr) => {
        const running = arr.slice(0, idx + 1).reduce((s, item) => s + item.recette - item.depense, r2(caisseN1 + banqueN1));
        return { ...l, solde: r2(running) };
      }),
      soldeAReporter: r2(caisseN + banqueN),
    },
    creancesImpayees: (extras.creancesClients || []).slice(0, 14).map((c) => ({
      date: c.date,
      numeroFacture: c.numero,
      client: c.client,
      montant: c.montant,
      datePaiement: c.datePaiement,
    })),
    dettesAPayer: (extras.dettesFournisseurs || []).slice(0, 14).map((d) => ({
      date: d.date,
      numeroFacture: d.numero,
      fournisseur: d.fournisseur,
      montant: d.montant,
      datePaiement: d.datePaiement,
    })),
  };

  const listeNotes: NoteListeStatus[] = NOTES_SMT_LIST.map((n) => {
    let applicable = true;
    if (n.numeroNote === 'Note 1') applicable = immoNetN > 0 || smtData.note1Materiel.length > 0;
    if (n.numeroNote === 'Note 2') applicable = stockN > 0 || stockN1 > 0 || smtData.note2Stocks.lignes.length > 0;
    if (n.numeroNote === 'Note 3') applicable = creancesN > 0 || dettesN > 0 || creancesN1 > 0 || dettesN1 > 0;
    return { ...n, applicable };
  });

  const notesAnnexes: NoteAnnexeComputed[] = listeNotes.map((st) => ({
    numeroNote: st.numeroNote,
    libelleNote: st.libelleNote,
    applicable: st.applicable,
    contenuJson: {
      applicable: st.applicable,
      data:
        st.numeroNote === 'Note 1'
          ? smtData.note1Materiel
          : st.numeroNote === 'Note 2'
            ? smtData.note2Stocks
            : st.numeroNote === 'Note 3'
              ? smtData.note3CreancesDettes
              : smtData.note4Tresorerie,
    },
  }));

  return { smtData, listeNotes, notesAnnexes };
}
