import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { ExportFecDto } from '../dto/fiscalite.dto';

export interface FecLigne {
  codeJournal: string;
  libJournal: string;
  numEcriture: string;
  dateEcriture: string; // AAAAMMJJ
  numCompte: string;
  libCompte: string;
  numCompteAux?: string;
  libCompteAux?: string;
  refPiece: string;
  datePiece: string; // AAAAMMJJ
  libEcriture: string;
  montDebit: number;
  montCredit: number;
  letEcriture?: string;
  dateLetEcriture?: string; // AAAAMMJJ
  dateValid: string; // AAAAMMJJ
  montDevise?: number;
  codeDevise?: string;
}

@Injectable()
export class FecService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Arrêté 1085-C Bénin : En-tête officiel des 18 colonnes normalisées
   */
  readonly COLONNES_OFFICIELLES_18 = [
    'CodeJournal',
    'LibJournal',
    'NumEcriture',
    'DateEcriture',
    'NumCompte',
    'LibCompte',
    'NumCompteAux',
    'LibCompteAux',
    'RefPiece',
    'DatePiece',
    'LibEcriture',
    'MontDebit',
    'MontCredit',
    'LetEcriture',
    'DateLetEcriture',
    'DateValid',
    'MontDevise',
    'CodeDevise',
  ];

  formatDateAaaammjj(date: Date | string): string {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) {
      return '';
    }
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  }

  private sanitizeField(value?: string | null): string {
    if (!value) return '';
    return String(value).replace(/[\r\n;\t]+/g, ' ').trim();
  }

  /**
   * Valide la conformité d'un jeu d'écritures aux normes de l'Arrêté 1085-C
   */
  validerConformite(lignes: FecLigne[]) {
    const anomalies: string[] = [];

    let totalDebit = 0;
    let totalCredit = 0;

    lignes.forEach((l, index) => {
      const ligneNum = index + 1;

      // 1. Contrôle des champs obligatoires
      if (!l.codeJournal) anomalies.push(`Ligne ${ligneNum} : CodeJournal manquant.`);
      if (!l.libJournal) anomalies.push(`Ligne ${ligneNum} : LibJournal manquant.`);
      if (!l.numEcriture) anomalies.push(`Ligne ${ligneNum} : NumEcriture manquant.`);
      if (!l.dateEcriture || l.dateEcriture.length !== 8) {
        anomalies.push(`Ligne ${ligneNum} : DateEcriture invalide (format AAAAMMJJ requis).`);
      }
      if (!l.numCompte || l.numCompte.length < 3) {
        anomalies.push(`Ligne ${ligneNum} : NumCompte SYSCOHADA invalide (au moins 3 chiffres requis).`);
      }
      if (!l.libCompte) anomalies.push(`Ligne ${ligneNum} : LibCompte manquant.`);
      if (!l.refPiece) anomalies.push(`Ligne ${ligneNum} : RefPiece justificative manquante.`);
      if (!l.datePiece || l.datePiece.length !== 8) {
        anomalies.push(`Ligne ${ligneNum} : DatePiece invalide (format AAAAMMJJ requis).`);
      }
      if (!l.libEcriture) anomalies.push(`Ligne ${ligneNum} : LibEcriture manquant.`);
      if (!l.dateValid || l.dateValid.length !== 8) {
        anomalies.push(`Ligne ${ligneNum} : DateValid invalide (format AAAAMMJJ requis).`);
      }

      // 2. Contrôle des montants
      const debit = Number(l.montDebit) || 0;
      const credit = Number(l.montCredit) || 0;
      totalDebit += debit;
      totalCredit += credit;

      if (debit < 0 || credit < 0) {
        anomalies.push(`Ligne ${ligneNum} : Les montants débit et crédit doivent être positifs.`);
      }
      if (debit === 0 && credit === 0) {
        anomalies.push(`Ligne ${ligneNum} : Écriture à montant nul (débit et crédit = 0).`);
      }
      if (debit > 0 && credit > 0) {
        anomalies.push(`Ligne ${ligneNum} : Une même ligne ne peut pas porter simultanément un débit et un crédit.`);
      }
    });

    // 3. Contrôle d'équilibre comptable (Débit == Crédit)
    const ecart = Math.abs(Math.round((totalDebit - totalCredit) * 100) / 100);
    const estEquilibre = ecart === 0;
    if (!estEquilibre) {
      anomalies.push(
        `Déséquilibre comptable global : Total Débit (${totalDebit.toLocaleString()}) ≠ Total Crédit (${totalCredit.toLocaleString()}), Écart = ${ecart.toLocaleString()} FCFA.`,
      );
    }

    return {
      conforme: anomalies.length === 0,
      nombreLignes: lignes.length,
      totalDebit: Math.round(totalDebit * 100) / 100,
      totalCredit: Math.round(totalCredit * 100) / 100,
      ecart,
      anomalies,
      referenceNorme: 'Arrêté n° 1085-C/MEF/CAB/SGM/DGI/DLC (République du Bénin)',
    };
  }

  /**
   * Génère le fichier plat FEC au format officiel Arrêté 1085-C
   * directement à partir des écritures comptables validées (ComptaEcriture / ComptaEcritureLigne)
   */
  async genererFichierFec(
    tenantId: string,
    taxContribuableId: string,
    dto: ExportFecDto,
  ) {
    const contribuable = await (this.prisma as any).taxContribuable.findFirst({
      where: { id: taxContribuableId, tenantId },
    });
    if (!contribuable) {
      throw new NotFoundException('Contribuable fiscal introuvable.');
    }

    const dateCloture = new Date(dto.dateCloture);
    if (Number.isNaN(dateCloture.getTime())) {
      throw new BadRequestException(
        'Date de clôture invalide. Que faire : renseignez une date de clôture valide au format AAAA-MM-JJ.',
      );
    }

    const ifu = contribuable.identifiantFiscalUnique.replace(/[^0-9A-Za-z]/g, '');
    const dateClotureAaaammjj = this.formatDateAaaammjj(dateCloture);
    const separateur = dto.separateur === 'POINT_VIRGULE' ? ';' : '\t';
    const extension = dto.formatFichier === 'CSV' ? 'csv' : 'txt';

    // Règle Art. 6 : Nom officiel FEC_IFU_AAAAMMJJ
    const nomFichier = `FEC_${ifu}_${dateClotureAaaammjj}.${extension}`;

    // Résoudre l'exercice comptable correspondant à la date de clôture
    let exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: {
        tenantId,
        dateDebut: { lte: dateCloture },
        dateFin: { gte: dateCloture },
      },
      orderBy: { dateFin: 'desc' },
    });

    if (!exercice) {
      exercice = await (this.prisma as any).comptaExercice.findFirst({
        where: {
          tenantId,
          annee: dateCloture.getUTCFullYear(),
        },
        orderBy: { dateFin: 'desc' },
      });
    }

    const ecritureWhere: any = {
      tenantId,
      statut: 'VALIDEE',
    };

    if (exercice) {
      ecritureWhere.exerciceId = exercice.id;
    } else {
      const annee = dateCloture.getUTCFullYear();
      const debutAnnee = new Date(Date.UTC(annee, 0, 1, 0, 0, 0, 0));
      const finCloture = new Date(dateCloture);
      finCloture.setUTCHours(23, 59, 59, 999);
      ecritureWhere.dateEcriture = {
        gte: debutAnnee,
        lte: finCloture,
      };
    }

    // Récupérer toutes les lignes d'écritures comptables définitivement validées
    const lignesCompta = await (this.prisma as any).comptaEcritureLigne.findMany({
      where: {
        ecriture: ecritureWhere,
      },
      include: {
        compte: true,
        compteAuxiliaire: true,
        lettrage: true,
        ecriture: {
          include: {
            journal: true,
            validations: {
              where: { decision: 'VALIDEE' },
              orderBy: { decideLe: 'desc' },
              take: 1,
            },
          },
        },
      },
      orderBy: [
        { ecriture: { dateEcriture: 'asc' } },
        { ecriture: { numEcriture: 'asc' } },
        { ordre: 'asc' },
      ],
    });

    if (lignesCompta.length === 0) {
      const periodeLabel = exercice
        ? `l'exercice ${exercice.code || exercice.annee}`
        : `la période clôturée au ${dto.dateCloture}`;
      throw new BadRequestException(
        `Aucune écriture comptable validée trouvée pour ${periodeLabel}. ` +
          `Que faire : saisissez puis validez définitivement vos écritures dans Comptabilité → File de Validation avant de générer le FEC.`,
      );
    }

    // Construire les lignes normalisées Arrêté 1085-C
    const lignes: FecLigne[] = lignesCompta.map((l: any) => {
      const e = l.ecriture;
      const j = e.journal;
      const c = l.compte;
      const aux = l.compteAuxiliaire;
      const lettrage = l.lettrage;

      const codeJournal = this.sanitizeField(j?.codeJournal);
      const libJournal = this.sanitizeField(j?.libelle);
      const isReportANouveau =
        j?.typeJournal === 'A_NOUVEAUX' ||
        ['AN', 'RAN'].includes(codeJournal.toUpperCase());

      const numEcriture = this.sanitizeField(e.numEcriture || `EC-${String(e.id).slice(0, 8)}`);
      const dateEcriture = this.formatDateAaaammjj(e.dateEcriture);
      const refPiece = this.sanitizeField(e.refPiece || numEcriture);
      const datePiece = this.formatDateAaaammjj(e.datePiece || e.dateEcriture);
      const validDate =
        e.validations && e.validations[0]
          ? e.validations[0].decideLe
          : e.modifieLe || e.creeLe || e.dateEcriture;

      const libEcriture = isReportANouveau
        ? 'REPORT' // Valeur imposée par l'Arrêté 1085-C Art. 5 alinéa final
        : this.sanitizeField(l.libelleLigne || e.libelle);

      const montDevise =
        l.montantDevise != null && Number(l.montantDevise) > 0
          ? Number(l.montantDevise)
          : undefined;

      return {
        codeJournal,
        libJournal,
        numEcriture,
        dateEcriture,
        numCompte: this.sanitizeField(c?.numeroCompte),
        libCompte: this.sanitizeField(c?.libelle),
        numCompteAux: aux?.numeroAuxiliaire ? this.sanitizeField(aux.numeroAuxiliaire) : undefined,
        libCompteAux: aux?.libelle ? this.sanitizeField(aux.libelle) : undefined,
        refPiece,
        datePiece,
        libEcriture,
        montDebit: Number(l.montantDebit || 0),
        montCredit: Number(l.montantCredit || 0),
        letEcriture: lettrage?.codeLettre ? this.sanitizeField(lettrage.codeLettre) : undefined,
        dateLetEcriture: lettrage?.lettreLe ? this.formatDateAaaammjj(lettrage.lettreLe) : undefined,
        dateValid: this.formatDateAaaammjj(validDate),
        montDevise,
        codeDevise: this.sanitizeField(l.codeDevise) || 'XOF',
      };
    });

    // Validation préalable de conformité
    const auditConformite = this.validerConformite(lignes);

    // Construction du flux textuel
    const header = this.COLONNES_OFFICIELLES_18.join(separateur);
    const rows = lignes.map((l) => [
      l.codeJournal,
      l.libJournal,
      l.numEcriture,
      l.dateEcriture,
      l.numCompte,
      l.libCompte,
      l.numCompteAux || '',
      l.libCompteAux || '',
      l.refPiece,
      l.datePiece,
      l.libEcriture,
      l.montDebit ? l.montDebit.toFixed(2).replace('.', ',') : '0,00',
      l.montCredit ? l.montCredit.toFixed(2).replace('.', ',') : '0,00',
      l.letEcriture || '',
      l.dateLetEcriture || '',
      l.dateValid,
      l.montDevise ? l.montDevise.toFixed(2).replace('.', ',') : '',
      l.codeDevise || 'XOF',
    ].join(separateur));

    const contenuFichier = [header, ...rows].join('\r\n');

    return {
      nomFichier,
      contenuFichier,
      mimeType: dto.formatFichier === 'CSV' ? 'text/csv; charset=ISO-8859-15' : 'text/plain; charset=ISO-8859-15',
      tailleOctets: Buffer.byteLength(contenuFichier, 'utf8'),
      auditConformite,
      lignes,
    };
  }
}
