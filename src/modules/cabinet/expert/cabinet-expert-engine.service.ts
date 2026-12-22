import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

export interface AuditControlItem {
  code: string;
  categorie: string;
  titre: string;
  severite: 'CRITIQUE' | 'ALERTE' | 'INFO' | 'CONFORME';
  statut: 'ANOMALIE' | 'CONFORME';
  nbOccurrences: number;
  montantImpact: number;
  details: string;
  recommandation: string;
  elements?: Array<{
    reference: string;
    libelle: string;
    montant?: number;
    date?: string;
  }>;
}

@Injectable()
export class CabinetExpertEngineService {
  constructor(private readonly prisma: PrismaService) {}

  private async verifyCompanyAccess(cabinetTenantId: string, companyTenantId: string) {
    if (cabinetTenantId === companyTenantId) {
      const t = await this.prisma.tenant.findUnique({ where: { id: companyTenantId } });
      if (!t) throw new NotFoundException('Dossier introuvable.');
      return t;
    }
    const link = await (this.prisma as any).cabinetCompanyAccess.findFirst({
      where: {
        cabinetTenantId,
        companyTenantId,
        isActive: true,
      },
    });
    if (!link) {
      throw new NotFoundException(
        'Ce dossier entreprise n’est pas rattaché activement à votre cabinet.',
      );
    }
    const tenant = await this.prisma.tenant.findUnique({ where: { id: companyTenantId } });
    if (!tenant) throw new NotFoundException('Entreprise introuvable.');
    return tenant;
  }

  private async getActiveExercice(companyTenantId: string, annee?: number) {
    const exercices = await (this.prisma as any).comptaExercice.findMany({
      where: { tenantId: companyTenantId },
      include: { periodes: { orderBy: { dateDebut: 'asc' } } },
      orderBy: { dateDebut: 'desc' },
    });
    if (!exercices.length) return null;
    if (annee) {
      const exact = exercices.find(
        (e: any) =>
          new Date(e.dateDebut).getFullYear() === annee ||
          String(e.code || '').includes(String(annee)),
      );
      if (exact) return exact;
    }
    return exercices.find((e: any) => e.statut === 'OUVERT') || exercices[0];
  }

  private async getValidatedBalance(companyTenantId: string, exerciceId?: string) {
    const rows: Array<{
      numeroCompte: string;
      intitule: string;
      debit: any;
      credit: any;
    }> = exerciceId
      ? await (this.prisma as any).$queryRaw`
          SELECT c.numero_compte AS "numeroCompte",
                 c.libelle AS "intitule",
                 COALESCE(SUM(l.montant_debit), 0) AS "debit",
                 COALESCE(SUM(l.montant_credit), 0) AS "credit"
          FROM compta_ecriture_ligne l
          INNER JOIN compta_ecriture e ON e.id = l.ecriture_id
          INNER JOIN compta_compte c ON c.id = l.compte_id
          WHERE e.tenant_id = ${companyTenantId}
            AND e.statut = 'VALIDEE'
            AND e.exercice_id = ${exerciceId}
            AND c.tenant_id = ${companyTenantId}
          GROUP BY c.numero_compte, c.libelle
        `
      : await (this.prisma as any).$queryRaw`
          SELECT c.numero_compte AS "numeroCompte",
                 c.libelle AS "intitule",
                 COALESCE(SUM(l.montant_debit), 0) AS "debit",
                 COALESCE(SUM(l.montant_credit), 0) AS "credit"
          FROM compta_ecriture_ligne l
          INNER JOIN compta_ecriture e ON e.id = l.ecriture_id
          INNER JOIN compta_compte c ON c.id = l.compte_id
          WHERE e.tenant_id = ${companyTenantId}
            AND e.statut = 'VALIDEE'
            AND c.tenant_id = ${companyTenantId}
          GROUP BY c.numero_compte, c.libelle
        `;

    const balance = (rows || []).map((r) => {
      const debit = Math.round(Number(r.debit || 0) * 100) / 100;
      const credit = Math.round(Number(r.credit || 0) * 100) / 100;
      const solde = Math.round((debit - credit) * 100) / 100;
      return {
        numeroCompte: String(r.numeroCompte || ''),
        intitule: String(r.intitule || ''),
        debit,
        credit,
        solde,
      };
    });

    return { balance };
  }

  private sumPrefixes(
    balance: Array<{ numeroCompte: string; debit: number; credit: number; solde: number }>,
    prefixes: string[],
    mode: 'DEBIT_MINUS_CREDIT' | 'CREDIT_MINUS_DEBIT' = 'DEBIT_MINUS_CREDIT',
  ) {
    let total = 0;
    for (const b of balance) {
      if (prefixes.some((p) => b.numeroCompte.startsWith(p))) {
        total += mode === 'DEBIT_MINUS_CREDIT' ? b.debit - b.credit : b.credit - b.debit;
      }
    }
    return Math.round(total);
  }

  // =========================================================================
  // P0.1 — SCANNER AUTOMATIQUE D'AUDIT AVANT CLÔTURE (8 CONTRÔLES OHADA)
  // =========================================================================

  async runAuditControls(cabinetTenantId: string, companyTenantId: string, annee?: number) {
    const company = await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const exercice = await this.getActiveExercice(companyTenantId, annee);
    const exerciceAnnee = exercice
      ? new Date(exercice.dateDebut).getFullYear()
      : annee || new Date().getFullYear();

    const cutoff90 = new Date();
    cutoff90.setDate(cutoff90.getDate() - 90);

    // Exécution parallèle de tous les contrôles SQL (évite 6 RTT séquentiels vers Neon)
    const [
      { balance },
      nonLettreesAnciennes,
      nonValidees,
      tvaDecls,
      bulletins,
      actifs,
    ] = await Promise.all([
      this.getValidatedBalance(companyTenantId, exercice?.id),
      (this.prisma as any).comptaEcritureLigne
        ?.findMany({
          where: {
            lettrageId: null,
            compte: {
              tenantId: companyTenantId,
              OR: [
                { numeroCompte: { startsWith: '401' } },
                { numeroCompte: { startsWith: '411' } },
              ],
            },
            ecriture: {
              tenantId: companyTenantId,
              statut: 'VALIDEE',
              ...(exercice?.id ? { exerciceId: exercice.id } : {}),
              dateEcriture: { lt: cutoff90 },
            },
          },
          select: {
            montantDebit: true,
            montantCredit: true,
            libelleLigne: true,
            compte: { select: { numeroCompte: true } },
            ecriture: { select: { libelle: true, dateEcriture: true } },
          },
          take: 100,
        })
        .catch(() => []) ?? [],
      (this.prisma as any).comptaEcriture
        ?.findMany({
          where: {
            tenantId: companyTenantId,
            ...(exercice?.id ? { exerciceId: exercice.id } : {}),
            statut: { in: ['BROUILLON', 'EN_ATTENTE_VALIDATION', 'REJETEE'] },
          },
          select: {
            id: true,
            numEcriture: true,
            statut: true,
            libelle: true,
            dateEcriture: true,
          },
          take: 25,
          orderBy: { dateEcriture: 'desc' },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).fiscalTvaDeclaration
        ?.findMany({
          where: { tenantId: companyTenantId },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).rhBulletinPaie
        ?.findMany({
          where: { tenantId: companyTenantId },
        })
        .catch(() => []) ?? [],
      (this.prisma as any).fixedAsset
        ?.findMany({
          where: { tenantId: companyTenantId, status: 'ACTIVE' },
          include: { depreciations: true },
        })
        .catch(() => []) ?? [],
    ]);
    const controls: AuditControlItem[] = [];

    // 1. Caisse créditrice (compte 57* avec solde créditeur)
    const caissesCreditrices = balance.filter(
      (b) => b.numeroCompte.startsWith('57') && b.solde < -0.01,
    );
    controls.push({
      code: 'AUD-01',
      categorie: 'Trésorerie',
      titre: 'Contrôle de caisse créditrice (comptes 57)',
      severite: caissesCreditrices.length > 0 ? 'CRITIQUE' : 'CONFORME',
      statut: caissesCreditrices.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: caissesCreditrices.length,
      montantImpact: Math.round(
        caissesCreditrices.reduce((s, b) => s + Math.abs(b.solde), 0),
      ),
      details:
        caissesCreditrices.length > 0
          ? `${caissesCreditrices.length} compte(s) de caisse présentent un solde créditeur anormal.`
          : 'Aucun compte de caisse (57) n’est créditeur.',
      recommandation:
        'Vérifiez les encaissements non enregistrés ou les erreurs d’imputation entre caisse et banque avant clôture.',
      elements: caissesCreditrices.map((b) => ({
        reference: b.numeroCompte,
        libelle: b.intitule,
        montant: Math.round(b.solde),
      })),
    });

    // 2. Comptes d'attente non soldés (471, 472, 58)
    const comptesAttente = balance.filter(
      (b) =>
        (b.numeroCompte.startsWith('471') ||
          b.numeroCompte.startsWith('472') ||
          b.numeroCompte.startsWith('58')) &&
        Math.abs(b.solde) > 0.01,
    );
    controls.push({
      code: 'AUD-02',
      categorie: 'Comptes transitoires',
      titre: 'Comptes d’attente et virements internes non soldés (471, 472, 58)',
      severite: comptesAttente.length > 0 ? 'CRITIQUE' : 'CONFORME',
      statut: comptesAttente.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: comptesAttente.length,
      montantImpact: Math.round(
        comptesAttente.reduce((s, b) => s + Math.abs(b.solde), 0),
      ),
      details:
        comptesAttente.length > 0
          ? `${comptesAttente.length} compte(s) transitoire(s) restent non soldés.`
          : 'Tous les comptes d’attente (471/472) et virements internes (58) sont soldés.',
      recommandation:
        'Reclassez tous les montants en attente vers leurs comptes définitifs (charges, produits ou tiers) avant établissement du bilan.',
      elements: comptesAttente.map((b) => ({
        reference: b.numeroCompte,
        libelle: b.intitule,
        montant: Math.round(b.solde),
      })),
    });

    // 3. Comptes tiers de sens anormal (401 débiteurs / 411 créditeurs)
    const tiersAnormaux = balance.filter(
      (b) =>
        (b.numeroCompte.startsWith('401') && b.solde > 1) ||
        (b.numeroCompte.startsWith('411') && b.solde < -1),
    );
    controls.push({
      code: 'AUD-03',
      categorie: 'Tiers',
      titre: 'Comptes fournisseurs débiteurs (401) ou clients créditeurs (411)',
      severite: tiersAnormaux.length > 0 ? 'ALERTE' : 'CONFORME',
      statut: tiersAnormaux.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: tiersAnormaux.length,
      montantImpact: Math.round(
        tiersAnormaux.reduce((s, b) => s + Math.abs(b.solde), 0),
      ),
      details:
        tiersAnormaux.length > 0
          ? `${tiersAnormaux.length} compte(s) tiers présentent un solde de sens inversé.`
          : 'Les soldes fournisseurs (401) et clients (411) ont un sens comptable normal.',
      recommandation:
        'Vérifiez les avances/acomptes (à reclasser en 409 / 419), avoirs non comptabilisés ou règlements imputés deux fois.',
      elements: tiersAnormaux.map((b) => ({
        reference: b.numeroCompte,
        libelle: b.intitule,
        montant: Math.round(b.solde),
      })),
    });

    // 4. Lignes tiers non lettrées > 90 jours (filtrées directement en SQL)
    controls.push({
      code: 'AUD-04',
      categorie: 'Lettrage',
      titre: 'Écritures tiers (401/411) non lettrées de plus de 90 jours',
      severite: nonLettreesAnciennes.length > 0 ? 'ALERTE' : 'CONFORME',
      statut: nonLettreesAnciennes.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: nonLettreesAnciennes.length,
      montantImpact: Math.round(
        nonLettreesAnciennes.reduce(
          (s: number, l: any) =>
            s + Math.max(Number(l.montantDebit || 0), Number(l.montantCredit || 0)),
          0,
        ),
      ),
      details:
        nonLettreesAnciennes.length > 0
          ? `${nonLettreesAnciennes.length} ligne(s) tiers anciennes restent non lettrées.`
          : 'Aucune écriture tiers ancienne non lettrée (> 90 jours).',
      recommandation:
        'Lancez le lettrage automatique de masse ou évaluez une provision pour créances douteuses (416/491).',
      elements: nonLettreesAnciennes.slice(0, 10).map((l: any) => ({
        reference: l.compte?.numeroCompte || '',
        libelle: l.ecriture?.libelle || l.libelleLigne || 'Écriture',
        montant: Math.round(Math.max(Number(l.montantDebit || 0), Number(l.montantCredit || 0))),
        date: l.ecriture?.dateEcriture
          ? new Date(l.ecriture.dateEcriture).toISOString().slice(0, 10)
          : undefined,
      })),
    });

    // 5. Écritures non validées (BROUILLON / EN_ATTENTE_VALIDATION) sur l'exercice
    controls.push({
      code: 'AUD-05',
      categorie: 'Clôture',
      titre: 'Écritures en brouillon, en attente ou rejetées sur l’exercice',
      severite: nonValidees.length > 0 ? 'CRITIQUE' : 'CONFORME',
      statut: nonValidees.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: nonValidees.length,
      montantImpact: 0,
      details:
        nonValidees.length > 0
          ? `${nonValidees.length} écriture(s) non validée(s) empêchent la clôture définitive.`
          : 'Toutes les écritures de l’exercice sont validées.',
      recommandation:
        'Validez ou supprimez tous les brouillons et écritures en attente avant d’éditer la liasse fiscale.',
      elements: nonValidees.slice(0, 8).map((e: any) => ({
        reference: e.numEcriture || e.statut,
        libelle: e.libelle,
        date: e.dateEcriture ? new Date(e.dateEcriture).toISOString().slice(0, 10) : undefined,
      })),
    });

    // 6. Cadrage TVA (CA comptable classe 70 vs déclarations TVA)
    const caComptable = this.sumPrefixes(balance, ['70'], 'CREDIT_MINUS_DEBIT');
    const caDeclareTva = tvaDecls
      .filter((d: any) => {
        const y = d.annee || (d.periodeDebut ? new Date(d.periodeDebut).getFullYear() : exerciceAnnee);
        return y === exerciceAnnee;
      })
      .reduce((s: number, d: any) => s + Number(d.caTaxable || d.baseImposable || 0), 0);
    const ecartTva = Math.abs(caComptable - Math.round(caDeclareTva));
    const hasTvaAlert = caComptable > 0 && ecartTva > Math.max(10000, caComptable * 0.05);
    controls.push({
      code: 'AUD-06',
      categorie: 'Cadrage Fiscal',
      titre: 'Cadrage Chiffre d’Affaires (Classe 70 vs Déclarations TVA)',
      severite: hasTvaAlert ? 'ALERTE' : 'CONFORME',
      statut: hasTvaAlert ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: hasTvaAlert ? 1 : 0,
      montantImpact: ecartTva,
      details: `CA comptable (70) : ${caComptable.toLocaleString('fr-FR')} FCFA | CA déclaré en TVA : ${Math.round(caDeclareTva).toLocaleString('fr-FR')} FCFA (écart : ${ecartTva.toLocaleString('fr-FR')} FCFA).`,
      recommandation:
        'Justifiez l’écart (ventes exonérées, exportations, décalage de fait générateur ou déclaration TVA manquante).',
    });

    // 7. Cadrage Paie (Comptes 66 vs Bulletins RH)
    const chargesPersonnel66 = this.sumPrefixes(balance, ['66'], 'DEBIT_MINUS_CREDIT');
    const masseSalarialeRh = bulletins
      .filter((b: any) => {
        const d = b.createdAt ? new Date(b.createdAt).getFullYear() : exerciceAnnee;
        return d === exerciceAnnee;
      })
      .reduce(
        (s: number, b: any) => s + Number(b.salaireBrut || 0) + Number(b.chargesPatronales || 0),
        0,
      );
    const ecartPaie = Math.abs(chargesPersonnel66 - Math.round(masseSalarialeRh));
    const hasPaieAlert =
      (chargesPersonnel66 > 0 || masseSalarialeRh > 0) &&
      ecartPaie > Math.max(10000, Math.max(chargesPersonnel66, masseSalarialeRh) * 0.05);
    controls.push({
      code: 'AUD-07',
      categorie: 'Cadrage Social',
      titre: 'Cadrage Masse Salariale (Comptes 66 vs Bulletins RH)',
      severite: hasPaieAlert ? 'ALERTE' : 'CONFORME',
      statut: hasPaieAlert ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: hasPaieAlert ? 1 : 0,
      montantImpact: ecartPaie,
      details: `Charges personnel (66) : ${chargesPersonnel66.toLocaleString('fr-FR')} FCFA | Bulletins RH : ${Math.round(masseSalarialeRh).toLocaleString('fr-FR')} FCFA.`,
      recommandation:
        'Vérifiez que tous les cycles de paie validés et charges sociales (CNSS/IPTS) ont bien été comptabilisés.',
    });

    // 8. Immobilisations sans dotation & doublons potentiels
    const immoSansDotation = actifs.filter(
      (a: any) =>
        !(a.depreciations || []).some(
          (dep: any) => Number(dep.fiscalYear || dep.annee) === exerciceAnnee,
        ),
    );
    controls.push({
      code: 'AUD-08',
      categorie: 'Immobilisations',
      titre: 'Immobilisations actives sans dotation d’amortissement sur l’exercice',
      severite: immoSansDotation.length > 0 ? 'ALERTE' : 'CONFORME',
      statut: immoSansDotation.length > 0 ? 'ANOMALIE' : 'CONFORME',
      nbOccurrences: immoSansDotation.length,
      montantImpact: Math.round(
        immoSansDotation.reduce((s: number, a: any) => s + Number(a.acquisitionCost || 0), 0),
      ),
      details:
        immoSansDotation.length > 0
          ? `${immoSansDotation.length} immobilisation(s) active(s) n’ont aucune dotation comptabilisée pour ${exerciceAnnee}.`
          : 'Toutes les immobilisations actives disposent de leur dotation annuelle (ou aucune immobilisation enregistrée).',
      recommandation:
        'Exécutez le calcul et la comptabilisation des amortissements depuis le module Immobilisations avant clôture.',
      elements: immoSansDotation.slice(0, 8).map((a: any) => ({
        reference: a.assetCode || a.id.slice(0, 8),
        libelle: a.name || 'Immobilisation',
        montant: Math.round(Number(a.acquisitionCost || 0)),
      })),
    });

    const critiques = controls.filter((c) => c.severite === 'CRITIQUE').length;
    const alertes = controls.filter((c) => c.severite === 'ALERTE').length;
    const conformes = controls.filter((c) => c.statut === 'CONFORME').length;
    const score = Math.max(0, Math.min(100, Math.round(100 - critiques * 20 - alertes * 8)));

    return {
      company: { id: company.id, name: company.name },
      exerciceAnnee,
      exerciceId: exercice?.id || null,
      scoreAudit: score,
      synthese: {
        totalControles: controls.length,
        conformes,
        alertes,
        critiques,
        pretPourCloture: critiques === 0,
      },
      controls,
    };
  }

  // =========================================================================
  // P0.2 — TABLEAU DE PASSAGE RÉSULTAT COMPTABLE -> RÉSULTAT FISCAL (IS)
  // =========================================================================

  async getPassageFiscal(cabinetTenantId: string, companyTenantId: string, annee?: number) {
    const company = await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const exercice = await this.getActiveExercice(companyTenantId, annee);
    const exerciceAnnee = exercice
      ? new Date(exercice.dateDebut).getFullYear()
      : annee || new Date().getFullYear();

    const { balance } = await this.getValidatedBalance(companyTenantId, exercice?.id);
    const produits = this.sumPrefixes(balance, ['7', '82', '84', '86', '88'], 'CREDIT_MINUS_DEBIT');
    const charges = this.sumPrefixes(balance, ['6', '81', '83', '85', '87'], 'DEBIT_MINUS_CREDIT');
    const resultatComptable = produits - charges;
    const chiffreAffaires = this.sumPrefixes(balance, ['70'], 'CREDIT_MINUS_DEBIT');

    const existing = await (this.prisma as any).cabinetPassageFiscal.findUnique({
      where: {
        cabinetTenantId_companyTenantId_exerciceAnnee: {
          cabinetTenantId,
          companyTenantId,
          exerciceAnnee,
        },
      },
    });

    if (existing) {
      return {
        ...existing,
        companyName: company.name,
        resultatComptableLive: resultatComptable,
        chiffreAffairesLive: chiffreAffaires,
      };
    }

    // Détection automatique de réintégrations potentielles (amendes/pénalités 647, dons 658)
    const penalites = this.sumPrefixes(balance, ['647'], 'DEBIT_MINUS_CREDIT');
    const suggestedReintegrations =
      penalites > 0
        ? [
            {
              code: 'REINT-647',
              libelle: 'Amendes et pénalités fiscales/pénales non déductibles (647)',
              montant: penalites,
            },
          ]
        : [];

    const totalReint = suggestedReintegrations.reduce((s, r) => s + r.montant, 0);
    const resultatFiscal = resultatComptable + totalReint;
    const tauxIs = 30;
    const isCalcule = resultatFiscal > 0 ? Math.round((resultatFiscal * tauxIs) / 100) : 0;
    const imf = Math.max(250000, Math.round(chiffreAffaires * 0.01));
    const isDu = Math.max(isCalcule, imf);

    return {
      id: null,
      cabinetTenantId,
      companyTenantId,
      companyName: company.name,
      exerciceAnnee,
      resultatComptable,
      resultatComptableLive: resultatComptable,
      chiffreAffaires,
      chiffreAffairesLive: chiffreAffaires,
      reintegrationsJson: suggestedReintegrations,
      deductionsJson: [],
      deficitsAnterieursJson: [
        { annee: exerciceAnnee - 1, montant: 0 },
        { annee: exerciceAnnee - 2, montant: 0 },
        { annee: exerciceAnnee - 3, montant: 0 },
      ],
      resultatFiscal,
      tauxIs,
      isCalcule,
      impotMinimumForfaitaire: imf,
      isDu,
      acomptesVerses: 0,
      soldeIs: isDu,
      statut: 'BROUILLON',
      visePar: null,
      notes: '',
    };
  }

  async savePassageFiscal(
    cabinetTenantId: string,
    companyTenantId: string,
    actorEmail: string,
    body: {
      exerciceAnnee: number;
      resultatComptable?: number;
      chiffreAffaires?: number;
      reintegrations?: Array<{ code: string; libelle: string; montant: number }>;
      deductions?: Array<{ code: string; libelle: string; montant: number }>;
      deficitsAnterieurs?: Array<{ annee: number; montant: number }>;
      tauxIs?: number;
      impotMinimumForfaitaire?: number;
      acomptesVerses?: number;
      statut?: string;
      notes?: string;
    },
  ) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const exerciceAnnee = Number(body.exerciceAnnee || new Date().getFullYear());
    const resultatComptable = Number(body.resultatComptable || 0);
    const chiffreAffaires = Number(body.chiffreAffaires || 0);
    const reintegrations = Array.isArray(body.reintegrations) ? body.reintegrations : [];
    const deductions = Array.isArray(body.deductions) ? body.deductions : [];
    const deficits = Array.isArray(body.deficitsAnterieurs) ? body.deficitsAnterieurs : [];

    const totalReint = reintegrations.reduce((s, r) => s + Number(r.montant || 0), 0);
    const totalDed = deductions.reduce((s, d) => s + Number(d.montant || 0), 0);
    const totalDeficits = deficits.reduce((s, d) => s + Number(d.montant || 0), 0);

    const rfAvantDeficit = resultatComptable + totalReint - totalDed;
    const resultatFiscal =
      rfAvantDeficit > 0 ? Math.max(0, rfAvantDeficit - totalDeficits) : rfAvantDeficit;

    const tauxIs = Number(body.tauxIs ?? 30);
    const isCalcule = resultatFiscal > 0 ? Math.round((resultatFiscal * tauxIs) / 100) : 0;
    const imf = Number(
      body.impotMinimumForfaitaire ?? Math.max(250000, Math.round(chiffreAffaires * 0.01)),
    );
    const isDu = Math.max(isCalcule, imf);
    const acomptesVerses = Number(body.acomptesVerses || 0);
    const soldeIs = isDu - acomptesVerses;
    const statut = body.statut || 'BROUILLON';

    return (this.prisma as any).cabinetPassageFiscal.upsert({
      where: {
        cabinetTenantId_companyTenantId_exerciceAnnee: {
          cabinetTenantId,
          companyTenantId,
          exerciceAnnee,
        },
      },
      update: {
        resultatComptable,
        chiffreAffaires,
        reintegrationsJson: reintegrations,
        deductionsJson: deductions,
        deficitsAnterieursJson: deficits,
        resultatFiscal,
        tauxIs,
        isCalcule,
        impotMinimumForfaitaire: imf,
        isDu,
        acomptesVerses,
        soldeIs,
        statut,
        visePar: statut === 'VALIDE' ? actorEmail : undefined,
        notes: body.notes ?? undefined,
      },
      create: {
        cabinetTenantId,
        companyTenantId,
        exerciceAnnee,
        resultatComptable,
        chiffreAffaires,
        reintegrationsJson: reintegrations,
        deductionsJson: deductions,
        deficitsAnterieursJson: deficits,
        resultatFiscal,
        tauxIs,
        isCalcule,
        impotMinimumForfaitaire: imf,
        isDu,
        acomptesVerses,
        soldeIs,
        statut,
        visePar: statut === 'VALIDE' ? actorEmail : null,
        notes: body.notes || null,
      },
    });
  }

  // =========================================================================
  // P0.3 — DOSSIER ANNUEL DE TRAVAIL (DAT / WORKPAPERS) & CIRCULARISATIONS
  // =========================================================================

  async listWorkpapers(cabinetTenantId: string, companyTenantId: string, annee?: number) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    return (this.prisma as any).cabinetWorkpaper.findMany({
      where: {
        cabinetTenantId,
        companyTenantId,
        ...(annee ? { exerciceAnnee: annee } : {}),
      },
      orderBy: [{ cycleCode: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async createWorkpaper(cabinetTenantId: string, companyTenantId: string, body: any) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    if (!body.titre?.trim() || !body.cycleCode?.trim()) {
      throw new BadRequestException('Le cycle OHADA et le titre sont obligatoires.');
    }
    const soldeComptable = Number(body.soldeComptable || 0);
    const soldeConfirme =
      body.soldeConfirme !== undefined && body.soldeConfirme !== null && body.soldeConfirme !== ''
        ? Number(body.soldeConfirme)
        : null;
    const ecart = soldeConfirme !== null ? soldeComptable - soldeConfirme : 0;

    return (this.prisma as any).cabinetWorkpaper.create({
      data: {
        cabinetTenantId,
        companyTenantId,
        exerciceAnnee: Number(body.exerciceAnnee || new Date().getFullYear()),
        typeItem: body.typeItem === 'CIRCULARISATION' ? 'CIRCULARISATION' : 'WORKPAPER',
        cycleCode: String(body.cycleCode).trim().toUpperCase(),
        compteNumero: body.compteNumero?.trim() || null,
        titre: String(body.titre).trim(),
        tiersNom: body.tiersNom?.trim() || null,
        tiersEmail: body.tiersEmail?.trim() || null,
        soldeComptable,
        soldeConfirme,
        ecart,
        pieceUrl: body.pieceUrl?.trim() || null,
        commentaire: body.commentaire?.trim() || null,
        statut: body.statut || (body.typeItem === 'CIRCULARISATION' ? 'ENVOYEE' : 'EN_COURS'),
      },
    });
  }

  async updateWorkpaper(
    cabinetTenantId: string,
    id: string,
    actorEmail: string,
    body: any,
  ) {
    const existing = await (this.prisma as any).cabinetWorkpaper.findFirst({
      where: { id, cabinetTenantId },
    });
    if (!existing) throw new NotFoundException('Feuille de travail introuvable.');

    const soldeComptable =
      body.soldeComptable !== undefined ? Number(body.soldeComptable) : existing.soldeComptable;
    const soldeConfirme =
      body.soldeConfirme !== undefined
        ? body.soldeConfirme === null || body.soldeConfirme === ''
          ? null
          : Number(body.soldeConfirme)
        : existing.soldeConfirme;
    const ecart = soldeConfirme !== null ? soldeComptable - soldeConfirme : 0;

    const updateData: any = {
      ...(body.commentaire !== undefined ? { commentaire: body.commentaire } : {}),
      ...(body.pieceUrl !== undefined ? { pieceUrl: body.pieceUrl } : {}),
      ...(body.statut !== undefined ? { statut: body.statut } : {}),
      soldeComptable,
      soldeConfirme,
      ecart,
    };

    if (body.visa === 'COLLABORATEUR') {
      updateData.viseCollaborateurPar = actorEmail;
      updateData.statut = 'VISE_COLLABORATEUR';
    } else if (body.visa === 'ASSOCIE') {
      updateData.viseAssociePar = actorEmail;
      updateData.dateVisaAssocie = new Date();
      updateData.statut = 'VISE_ASSOCIE';
    }

    return (this.prisma as any).cabinetWorkpaper.update({
      where: { id },
      data: updateData,
    });
  }

  async deleteWorkpaper(cabinetTenantId: string, id: string) {
    const existing = await (this.prisma as any).cabinetWorkpaper.findFirst({
      where: { id, cabinetTenantId },
    });
    if (!existing) throw new NotFoundException('Feuille de travail introuvable.');
    await (this.prisma as any).cabinetWorkpaper.delete({ where: { id } });
    return { deleted: true };
  }

  async getDatExport(cabinetTenantId: string, companyTenantId: string, annee?: number) {
    const [audit, passageFiscal, workpapers, attestations, plaquette] = await Promise.all([
      this.runAuditControls(cabinetTenantId, companyTenantId, annee),
      this.getPassageFiscal(cabinetTenantId, companyTenantId, annee),
      this.listWorkpapers(cabinetTenantId, companyTenantId, annee),
      this.listAttestations(cabinetTenantId, companyTenantId),
      this.getPlaquetteGestion(cabinetTenantId, companyTenantId, annee),
    ]);

    return {
      generatedAt: new Date().toISOString(),
      company: audit.company,
      exerciceAnnee: audit.exerciceAnnee,
      audit,
      passageFiscal,
      workpapers,
      attestations,
      plaquette,
    };
  }

  // =========================================================================
  // P0.4 — ATTESTATION OFFICIELLE ONECCA/OHADA SCELLEMENT SHA-256
  // =========================================================================

  async listAttestations(cabinetTenantId: string, companyTenantId: string) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    return (this.prisma as any).cabinetAttestationScellee.findMany({
      where: { cabinetTenantId, companyTenantId },
      orderBy: { dateEmission: 'desc' },
    });
  }

  async createAttestationScellee(
    cabinetTenantId: string,
    companyTenantId: string,
    actorEmail: string,
    body: {
      exerciceAnnee: number;
      typeMission?: string;
      signataireNom?: string;
      numeroOrdre?: string;
      reserveTexte?: string;
    },
  ) {
    const company = await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const entite = await this.prisma.cabinetEntite.findUnique({
      where: { tenantId: cabinetTenantId },
    });
    const exerciceAnnee = Number(body.exerciceAnnee || new Date().getFullYear());
    const exercice = await this.getActiveExercice(companyTenantId, exerciceAnnee);
    const { balance } = await this.getValidatedBalance(companyTenantId, exercice?.id);

    const nbEcrituresValidees = await (this.prisma as any).comptaEcriture.count({
      where: {
        tenantId: companyTenantId,
        ...(exercice?.id ? { exerciceId: exercice.id } : {}),
        statut: 'VALIDEE',
      },
    });

    const totalActif = balance
      .filter((b) => /^[2345]/.test(b.numeroCompte) && b.solde > 0)
      .reduce((s, b) => s + b.solde, 0);
    const chiffreAffaires = this.sumPrefixes(balance, ['70'], 'CREDIT_MINUS_DEBIT');
    const produits = this.sumPrefixes(balance, ['7', '82', '84', '86', '88'], 'CREDIT_MINUS_DEBIT');
    const charges = this.sumPrefixes(balance, ['6', '81', '83', '85', '87'], 'DEBIT_MINUS_CREDIT');
    const resultatNet = produits - charges;

    const countExisting = await (this.prisma as any).cabinetAttestationScellee.count({
      where: { cabinetTenantId, exerciceAnnee },
    });
    const numeroAttestation = `ATT-${exerciceAnnee}-${String(countExisting + 1).padStart(4, '0')}`;
    const typeMission = body.typeMission || 'PRESENTATION';
    const signataireNom = body.signataireNom?.trim() || entite?.raisonSociale || actorEmail;
    const numeroOrdre = body.numeroOrdre?.trim() || entite?.numeroInscriptionOrdre || 'ONECCA-EN-COURS';

    const payloadToSeal = JSON.stringify({
      cabinetTenantId,
      companyTenantId,
      companyName: company.name,
      exerciceAnnee,
      typeMission,
      numeroAttestation,
      numeroOrdre,
      signataireNom,
      totalBilan: Math.round(totalActif),
      chiffreAffaires,
      resultatNet,
      nbEcrituresValidees,
      timestamp: new Date().toISOString(),
    });
    const sha256Hash = crypto.createHash('sha256').update(payloadToSeal).digest('hex');

    return (this.prisma as any).cabinetAttestationScellee.create({
      data: {
        cabinetTenantId,
        companyTenantId,
        exerciceAnnee,
        typeMission,
        numeroAttestation,
        numeroOrdre,
        signataireNom,
        reserveTexte: body.reserveTexte?.trim() || null,
        totalBilan: Math.round(totalActif),
        chiffreAffaires,
        resultatNet,
        nbEcrituresValidees,
        sha256Hash,
        statut: 'EMISE',
      },
    });
  }

  // =========================================================================
  // P1.1 — COLLECTE DE PIÈCES & PRÉ-COMPTABILISATION (OCR STRUCTURÉ + 1-CLIC)
  // =========================================================================

  async listPiecesPrecompta(cabinetTenantId: string, companyTenantId: string) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    return (this.prisma as any).cabinetPiecePrecompta.findMany({
      where: { cabinetTenantId, companyTenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createPiecePrecompta(cabinetTenantId: string, companyTenantId: string, body: any) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);

    // Extraction intelligente depuis texte OCR brut si fourni
    let fournisseurNom = String(body.fournisseurNom || '').trim();
    let fournisseurIfu = String(body.fournisseurIfu || '').trim();
    let numeroFacture = String(body.numeroFacture || '').trim();
    let montantHt = Number(body.montantHt || 0);
    let montantTva = Number(body.montantTva || 0);
    let montantTtc = Number(body.montantTtc || 0);

    const rawText = String(body.texteExtrait || '').trim();
    if (rawText) {
      if (!fournisseurIfu) {
        const mIfu = rawText.match(/IFU\s*[:#-]?\s*(\d{10,15})/i);
        if (mIfu) fournisseurIfu = mIfu[1];
      }
      if (!numeroFacture) {
        const mFac = rawText.match(/(?:FACTURE|FAC|N°)\s*[:#-]?\s*([A-Z0-9\/-]{3,24})/i);
        if (mFac) numeroFacture = mFac[1];
      }
      if (!montantTtc) {
        const mTtc = rawText.match(/(?:TTC|TOTAL\s+A\s+PAYER|NET\s+A\s+PAYER)\s*[:=]?\s*([\d\s.,]+)/i);
        if (mTtc) montantTtc = Number(mTtc[1].replace(/\s/g, '').replace(',', '.')) || 0;
      }
      if (!montantHt && montantTtc > 0) {
        const mTva = rawText.match(/TVA\s*(?:\(\d+%\))?\s*[:=]?\s*([\d\s.,]+)/i);
        if (mTva) {
          montantTva = Number(mTva[1].replace(/\s/g, '').replace(',', '.')) || 0;
          montantHt = Math.max(0, montantTtc - montantTva);
        } else {
          montantHt = Math.round(montantTtc / 1.18);
          montantTva = montantTtc - montantHt;
        }
      }
    }

    if (montantTtc <= 0 && montantHt > 0) {
      montantTtc = montantHt + montantTva;
    }
    if (!fournisseurNom) fournisseurNom = 'Fournisseur divers';

    return (this.prisma as any).cabinetPiecePrecompta.create({
      data: {
        cabinetTenantId,
        companyTenantId,
        fichierNom: String(body.fichierNom || `facture_${Date.now()}.pdf`).trim(),
        fichierUrl: body.fichierUrl?.trim() || null,
        fournisseurNom,
        fournisseurIfu: fournisseurIfu || null,
        numeroFacture: numeroFacture || null,
        dateFacture: body.dateFacture ? new Date(body.dateFacture) : new Date(),
        montantHt: Math.round(montantHt),
        montantTva: Math.round(montantTva),
        montantTtc: Math.round(montantTtc),
        compteChargeNumero: String(body.compteChargeNumero || '6011').trim(),
        compteTvaNumero: body.compteTvaNumero ? String(body.compteTvaNumero).trim() : '4452',
        compteTiersNumero: String(body.compteTiersNumero || '4011').trim(),
        journalCode: String(body.journalCode || 'ACH').trim().toUpperCase(),
        texteExtrait: rawText || null,
        statut: 'A_TRAITER',
      },
    });
  }

  private async findOrCreateCompte(companyTenantId: string, numero: string, fallbackIntitule: string) {
    let compte = await (this.prisma as any).comptaCompte.findFirst({
      where: { tenantId: companyTenantId, numeroCompte: numero },
    });
    if (!compte) {
      compte = await (this.prisma as any).comptaCompte.findFirst({
        where: {
          tenantId: companyTenantId,
          numeroCompte: { startsWith: numero.slice(0, 3) },
          estImputable: true,
        },
      });
    }
    if (!compte) {
      const classe = Number(numero[0]) || 6;
      compte = await (this.prisma as any).comptaCompte.create({
        data: {
          tenantId: companyTenantId,
          numeroCompte: numero,
          intitule: fallbackIntitule,
          classe,
          typeCompte: classe <= 5 ? 'BILAN' : 'GESTION',
          sensNormal: [2, 3, 5, 6, 8].includes(classe) ? 'DEBIT' : 'CREDIT',
          estImputable: true,
          actif: true,
        },
      });
    }
    return compte;
  }

  async comptabiliserPiecePrecompta(
    cabinetTenantId: string,
    companyTenantId: string,
    pieceId: string,
    actorId: string | null,
  ) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const piece = await (this.prisma as any).cabinetPiecePrecompta.findFirst({
      where: { id: pieceId, cabinetTenantId, companyTenantId },
    });
    if (!piece) throw new NotFoundException('Pièce introuvable.');
    if (piece.statut === 'COMPTABILISEE') {
      throw new BadRequestException('Cette pièce a déjà été comptabilisée.');
    }
    if (piece.montantTtc <= 0) {
      throw new BadRequestException('Le montant TTC de la pièce doit être supérieur à 0.');
    }

    const exercice = await this.getActiveExercice(companyTenantId);
    if (!exercice) {
      throw new BadRequestException('Aucun exercice comptable ouvert sur ce dossier.');
    }

    const journaux = await (this.prisma as any).comptaJournal.findMany({
      where: { tenantId: companyTenantId },
    });
    const journal =
      journaux.find((j: any) => j.codeJournal === piece.journalCode) ||
      journaux.find((j: any) => j.typeJournal === 'ACHATS') ||
      journaux[0];
    if (!journal) {
      throw new BadRequestException('Aucun journal comptable disponible sur ce dossier.');
    }

    const cptCharge = await this.findOrCreateCompte(
      companyTenantId,
      piece.compteChargeNumero,
      `Achats / Charges (${piece.compteChargeNumero})`,
    );
    const cptTiers = await this.findOrCreateCompte(
      companyTenantId,
      piece.compteTiersNumero,
      `Fournisseurs (${piece.compteTiersNumero})`,
    );
    const lignesData: any[] = [
      {
        ordre: 1,
        compteId: cptCharge.id,
        libelleLigne: `${piece.fournisseurNom}${piece.numeroFacture ? ` — ${piece.numeroFacture}` : ''}`,
        montantDebit: piece.montantHt > 0 ? piece.montantHt : piece.montantTtc,
        montantCredit: 0,
      },
    ];
    if (piece.montantTva > 0 && piece.compteTvaNumero) {
      const cptTva = await this.findOrCreateCompte(
        companyTenantId,
        piece.compteTvaNumero,
        'TVA récupérable sur achats',
      );
      lignesData.push({
        ordre: 2,
        compteId: cptTva.id,
        libelleLigne: `TVA déductible — ${piece.fournisseurNom}`,
        montantDebit: piece.montantTva,
        montantCredit: 0,
      });
    }
    lignesData.push({
      ordre: lignesData.length + 1,
      compteId: cptTiers.id,
      libelleLigne: `${piece.fournisseurNom}${piece.numeroFacture ? ` — ${piece.numeroFacture}` : ''}`,
      montantDebit: 0,
      montantCredit: piece.montantTtc,
    });

    const periode = exercice.periodes?.[0] || null;
    const ecriture = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId: companyTenantId,
        exerciceId: exercice.id,
        periodeId: periode?.id || null,
        journalId: journal.id,
        dateEcriture: piece.dateFacture || new Date(),
        datePiece: piece.dateFacture || new Date(),
        pieceRef: piece.numeroFacture || piece.fichierNom,
        libelle: `Pré-compta OCR — ${piece.fournisseurNom}${piece.numeroFacture ? ` (${piece.numeroFacture})` : ''}`,
        origine: 'M6',
        statut: 'BROUILLON',
        saisiPar: actorId || undefined,
        lignes: { create: lignesData },
      },
    });

    const updated = await (this.prisma as any).cabinetPiecePrecompta.update({
      where: { id: piece.id },
      data: { statut: 'COMPTABILISEE', ecritureId: ecriture.id },
    });

    return { piece: updated, ecritureId: ecriture.id };
  }

  // =========================================================================
  // P1.2 — ASSISTANT CUT-OFF (CCA / PCA / FNP / FAE / PROVISION) + EXTOURNE N+1
  // =========================================================================

  async generateCutoffEcriture(
    cabinetTenantId: string,
    companyTenantId: string,
    actorId: string | null,
    body: {
      typeCutoff: 'CCA' | 'PCA' | 'FNP' | 'FAE' | 'PROVISION_CLIENT';
      montant: number;
      compteContrepartie: string;
      libelle: string;
      dateCloture?: string;
      genererExtourneN1?: boolean;
    },
  ) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const montant = Math.round(Number(body.montant || 0));
    if (montant <= 0) {
      throw new BadRequestException('Le montant de régularisation doit être supérieur à 0.');
    }

    const exercice = await this.getActiveExercice(companyTenantId);
    if (!exercice) {
      throw new BadRequestException('Aucun exercice comptable ouvert sur ce dossier.');
    }
    const journaux = await (this.prisma as any).comptaJournal.findMany({
      where: { tenantId: companyTenantId },
    });
    const journalOd =
      journaux.find((j: any) => j.typeJournal === 'OD' || j.codeJournal === 'OD') || journaux[0];
    if (!journalOd) {
      throw new BadRequestException('Aucun journal OD disponible sur ce dossier.');
    }

    const mapping: Record<
      string,
      { compteRegul: string; intituleRegul: string; debitRegul: boolean }
    > = {
      CCA: { compteRegul: '476', intituleRegul: 'Charges constatées d’avance', debitRegul: true },
      PCA: { compteRegul: '477', intituleRegul: 'Produits constatés d’avance', debitRegul: false },
      FNP: { compteRegul: '4081', intituleRegul: 'Fournisseurs, factures non parvenues', debitRegul: false },
      FAE: { compteRegul: '4181', intituleRegul: 'Clients, factures à établir', debitRegul: true },
      PROVISION_CLIENT: {
        compteRegul: '491',
        intituleRegul: 'Dépréciations des comptes clients',
        debitRegul: false,
      },
    };
    const cfg = mapping[body.typeCutoff];
    if (!cfg) throw new BadRequestException('Type de régularisation inconnu.');

    const cptRegul = await this.findOrCreateCompte(
      companyTenantId,
      cfg.compteRegul,
      cfg.intituleRegul,
    );
    const cptContre = await this.findOrCreateCompte(
      companyTenantId,
      String(body.compteContrepartie || (body.typeCutoff === 'PROVISION_CLIENT' ? '6594' : '616')).trim(),
      `Compte contrepartie ${body.typeCutoff}`,
    );

    const dateCloture = body.dateCloture
      ? new Date(body.dateCloture)
      : new Date(exercice.dateFin);
    const lib = body.libelle?.trim() || `Régularisation ${body.typeCutoff} de clôture`;

    const lignesCloture = cfg.debitRegul
      ? [
          { ordre: 1, compteId: cptRegul.id, libelleLigne: lib, montantDebit: montant, montantCredit: 0 },
          { ordre: 2, compteId: cptContre.id, libelleLigne: lib, montantDebit: 0, montantCredit: montant },
        ]
      : [
          { ordre: 1, compteId: cptContre.id, libelleLigne: lib, montantDebit: montant, montantCredit: 0 },
          { ordre: 2, compteId: cptRegul.id, libelleLigne: lib, montantDebit: 0, montantCredit: montant },
        ];

    const ecritureCloture = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId: companyTenantId,
        exerciceId: exercice.id,
        journalId: journalOd.id,
        dateEcriture: dateCloture,
        datePiece: dateCloture,
        pieceRef: `CUTOFF-${body.typeCutoff}`,
        libelle: `[${body.typeCutoff}] ${lib}`,
        origine: 'CLOTURE',
        statut: 'BROUILLON',
        saisiPar: actorId || undefined,
        lignes: { create: lignesCloture },
      },
    });

    let ecritureExtourne: any = null;
    if (body.genererExtourneN1 !== false && body.typeCutoff !== 'PROVISION_CLIENT') {
      const nextYearDate = new Date(dateCloture);
      nextYearDate.setDate(nextYearDate.getDate() + 1);
      const lignesExtourne = lignesCloture.map((l, idx) => ({
        ordre: idx + 1,
        compteId: l.compteId,
        libelleLigne: `Extourne N+1 — ${lib}`,
        montantDebit: l.montantCredit,
        montantCredit: l.montantDebit,
      }));
      ecritureExtourne = await (this.prisma as any).comptaEcriture.create({
        data: {
          tenantId: companyTenantId,
          exerciceId: exercice.id,
          journalId: journalOd.id,
          dateEcriture: nextYearDate,
          datePiece: nextYearDate,
          pieceRef: `EXT-${body.typeCutoff}`,
          libelle: `[EXTOURNE ${body.typeCutoff}] ${lib}`,
          origine: 'EXTOURNE',
          statut: 'BROUILLON',
          saisiPar: actorId || undefined,
          lignes: { create: lignesExtourne },
        },
      });
    }

    return {
      ecritureClotureId: ecritureCloture.id,
      ecritureExtourneId: ecritureExtourne?.id || null,
      message: ecritureExtourne
        ? `Écriture ${body.typeCutoff} + Extourne N+1 générées en brouillon.`
        : `Écriture ${body.typeCutoff} générée en brouillon.`,
    };
  }

  // =========================================================================
  // P1.3 — RÈGLES BANCAIRES & LETTRAGE AUTOMATIQUE DE MASSE (401/411)
  // =========================================================================

  async listReglesBancaires(cabinetTenantId: string, companyTenantId: string) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    return (this.prisma as any).cabinetRegleBancaire.findMany({
      where: { cabinetTenantId, companyTenantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createRegleBancaire(cabinetTenantId: string, companyTenantId: string, body: any) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    if (!body.motCle?.trim() || !body.compteNumero?.trim()) {
      throw new BadRequestException('Le mot-clé et le numéro de compte cible sont requis.');
    }
    return (this.prisma as any).cabinetRegleBancaire.create({
      data: {
        cabinetTenantId,
        companyTenantId,
        motCle: String(body.motCle).trim(),
        sens: body.sens || 'DEBIT',
        compteNumero: String(body.compteNumero).trim(),
        compteTvaNumero: body.compteTvaNumero?.trim() || null,
        tauxTva: Number(body.tauxTva || 0),
        libelleAuto: body.libelleAuto?.trim() || null,
        actif: true,
      },
    });
  }

  async deleteRegleBancaire(cabinetTenantId: string, id: string) {
    const existing = await (this.prisma as any).cabinetRegleBancaire.findFirst({
      where: { id, cabinetTenantId },
    });
    if (!existing) throw new NotFoundException('Règle bancaire introuvable.');
    await (this.prisma as any).cabinetRegleBancaire.delete({ where: { id } });
    return { deleted: true };
  }

  async runLettrageAutoMasse(cabinetTenantId: string, companyTenantId: string) {
    await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const lignes = await (this.prisma as any).comptaEcritureLigne.findMany({
      where: {
        codeLettrage: null,
        ecriture: { tenantId: companyTenantId, statut: 'VALIDEE' },
        compte: {
          OR: [
            { numeroCompte: { startsWith: '401' } },
            { numeroCompte: { startsWith: '411' } },
          ],
        },
      },
      include: { compte: { select: { id: true, numeroCompte: true } } },
      orderBy: { id: 'asc' },
    });

    // Regrouper par compteId et appairer exactement Débit == Crédit
    const byCompte = new Map<string, any[]>();
    for (const l of lignes) {
      const list = byCompte.get(l.compteId) || [];
      list.push(l);
      byCompte.set(l.compteId, list);
    }

    let nbPaires = 0;
    let montantLettre = 0;
    const prefix = `L${String(Date.now()).slice(-4)}`;

    for (const [, list] of byCompte.entries()) {
      const debits = list.filter((l) => Number(l.montantDebit || 0) > 0);
      const credits = list.filter((l) => Number(l.montantCredit || 0) > 0);
      const usedCredits = new Set<string>();

      for (const d of debits) {
        const amtD = Math.round(Number(d.montantDebit || 0));
        const match = credits.find(
          (c) => !usedCredits.has(c.id) && Math.round(Number(c.montantCredit || 0)) === amtD,
        );
        if (match) {
          usedCredits.add(match.id);
          nbPaires += 1;
          montantLettre += amtD;
          const code = `${prefix}-${nbPaires}`;
          await (this.prisma as any).comptaEcritureLigne.updateMany({
            where: { id: { in: [d.id, match.id] } },
            data: { codeLettrage: code, dateLettrage: new Date() },
          });
        }
      }
    }

    return {
      nbPairesLettrees: nbPaires,
      nbLignesLettrees: nbPaires * 2,
      montantTotalLettre: montantLettre,
      message:
        nbPaires > 0
          ? `${nbPaires} paire(s) lettrée(s) automatiquement (${montantLettre.toLocaleString('fr-FR')} FCFA).`
          : 'Aucune paire Débit/Crédit exacte non lettrée trouvée sur les comptes 401/411.',
    };
  }

  // =========================================================================
  // P2.1 — PLAQUETTE DE GESTION (SIG, CAF, FR, BFR, TN) & ALERTE OHADA ART. 664
  // =========================================================================

  async getPlaquetteGestion(cabinetTenantId: string, companyTenantId: string, annee?: number) {
    const company = await this.verifyCompanyAccess(cabinetTenantId, companyTenantId);
    const exercice = await this.getActiveExercice(companyTenantId, annee);
    const exerciceAnnee = exercice
      ? new Date(exercice.dateDebut).getFullYear()
      : annee || new Date().getFullYear();

    const { balance } = await this.getValidatedBalance(companyTenantId, exercice?.id);

    // SIG SYSCOHADA
    const ventesMarchandises = this.sumPrefixes(balance, ['701'], 'CREDIT_MINUS_DEBIT');
    const achatsMarchandises = this.sumPrefixes(balance, ['601', '6031'], 'DEBIT_MINUS_CREDIT');
    const margeCommerciale = ventesMarchandises - achatsMarchandises;

    const chiffreAffaires = this.sumPrefixes(balance, ['70'], 'CREDIT_MINUS_DEBIT');
    const autresProduitsExpl = this.sumPrefixes(balance, ['71', '72', '73', '75'], 'CREDIT_MINUS_DEBIT');
    const consommationsIntermediaires = this.sumPrefixes(
      balance,
      ['602', '604', '605', '608', '61', '62', '63', '64', '65'],
      'DEBIT_MINUS_CREDIT',
    );
    const valeurAjoutee = chiffreAffaires + autresProduitsExpl - achatsMarchandises - consommationsIntermediaires;

    const chargesPersonnel = this.sumPrefixes(balance, ['66'], 'DEBIT_MINUS_CREDIT');
    const ebe = valeurAjoutee - chargesPersonnel;

    const dotationsAmort = this.sumPrefixes(balance, ['68', '69'], 'DEBIT_MINUS_CREDIT');
    const reprises = this.sumPrefixes(balance, ['78', '79'], 'CREDIT_MINUS_DEBIT');
    const resultatExploitation = ebe + reprises - dotationsAmort;

    const produitsFin = this.sumPrefixes(balance, ['77'], 'CREDIT_MINUS_DEBIT');
    const chargesFin = this.sumPrefixes(balance, ['67'], 'DEBIT_MINUS_CREDIT');
    const resultatFinancier = produitsFin - chargesFin;

    const produitsHao = this.sumPrefixes(balance, ['82', '84', '86', '88'], 'CREDIT_MINUS_DEBIT');
    const chargesHao = this.sumPrefixes(balance, ['81', '83', '85', '87', '89'], 'DEBIT_MINUS_CREDIT');
    const resultatNet = resultatExploitation + resultatFinancier + produitsHao - chargesHao;
    const caf = resultatNet + dotationsAmort - reprises;

    // Équilibre financier
    const capitalSocial = this.sumPrefixes(balance, ['101', '102', '103'], 'CREDIT_MINUS_DEBIT');
    const capitauxPropres = this.sumPrefixes(balance, ['10', '11', '12', '13', '14', '15'], 'CREDIT_MINUS_DEBIT') + resultatNet;
    const dettesFinancieres = this.sumPrefixes(balance, ['16', '17', '19'], 'CREDIT_MINUS_DEBIT');
    const actifImmobilise = this.sumPrefixes(balance, ['2'], 'DEBIT_MINUS_CREDIT');
    const fondsRoulement = capitauxPropres + dettesFinancieres - actifImmobilise;

    const stocks = this.sumPrefixes(balance, ['3'], 'DEBIT_MINUS_CREDIT');
    const creancesClients = this.sumPrefixes(balance, ['41'], 'DEBIT_MINUS_CREDIT');
    const dettesFournisseurs = this.sumPrefixes(balance, ['40'], 'CREDIT_MINUS_DEBIT');
    const bfr = stocks + creancesClients - dettesFournisseurs;
    const tresorerieNette = fondsRoulement - bfr;

    const dsoJours = chiffreAffaires > 0 ? Math.round((creancesClients / (chiffreAffaires * 1.18)) * 360) : 0;
    const achatsTotaux = this.sumPrefixes(balance, ['60', '61', '62', '63'], 'DEBIT_MINUS_CREDIT');
    const dpoJours = achatsTotaux > 0 ? Math.round((dettesFournisseurs / (achatsTotaux * 1.18)) * 360) : 0;

    // Alerte légale OHADA Art. 664 AUSCGIE : Capitaux propres < 50% du capital social
    const alerteArt664Ohada = capitalSocial > 0 && capitauxPropres < capitalSocial / 2;

    return {
      company: { id: company.id, name: company.name },
      exerciceAnnee,
      sig: {
        chiffreAffaires,
        margeCommerciale,
        valeurAjoutee,
        chargesPersonnel,
        ebe,
        resultatExploitation,
        resultatFinancier,
        resultatNet,
        caf,
      },
      equilibreFinancier: {
        capitalSocial,
        capitauxPropres,
        dettesFinancieres,
        actifImmobilise,
        fondsRoulement,
        stocks,
        creancesClients,
        dettesFournisseurs,
        bfr,
        tresorerieNette,
        dsoJours,
        dpoJours,
      },
      alerteLegale: {
        art664OhadaDeclenchee: alerteArt664Ohada,
        message: alerteArt664Ohada
          ? `ALERTE OHADA (Art. 664 AUSCGIE) : Les capitaux propres (${capitauxPropres.toLocaleString('fr-FR')} FCFA) sont inférieurs à la moitié du capital social (${Math.round(capitalSocial / 2).toLocaleString('fr-FR')} FCFA). Une Assemblée Générale Extraordinaire (AGE) doit être convoquée dans les 4 mois.`
          : 'Situation nette conforme à l’article 664 de l’AUSCGIE OHADA.',
      },
    };
  }
}
