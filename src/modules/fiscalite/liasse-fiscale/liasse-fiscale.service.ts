import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  computeBilanSN,
  computeResultatSN,
} from '../../comptabilite/etats-financiers/etats-financiers-calculator';
import { BalanceAccountItem } from '../../comptabilite/etats-financiers/syscohada-mapping';

@Injectable()
export class LiasseFiscaleService {
  constructor(private readonly prisma: PrismaService) {}

  private async computeChiffresM3(liasse: any) {
    const tenantId = liasse?.exerciceFiscal?.contribuable?.tenantId;
    const dateFin = liasse?.exerciceFiscal?.dateFin;
    if (!tenantId || !dateFin) return null;

    const annee = new Date(dateFin).getFullYear();
    const exercices = await (this.prisma as any).comptaExercice
      .findMany({
        where: { tenantId },
        orderBy: { dateFin: 'desc' },
      })
      .catch(() => []);

    const exN =
      exercices.find((e: any) => e.dateFin && new Date(e.dateFin).getFullYear() === annee) ||
      exercices[0];
    if (!exN) return null;

    const exN1 = exercices.find(
      (e: any) => e.id !== exN.id && e.dateFin && new Date(e.dateFin) < new Date(exN.dateDebut),
    );

    const buildBalance = async (exId?: string): Promise<BalanceAccountItem[]> => {
      if (!exId) return [];
      const lignes = await (this.prisma as any).comptaEcritureLigne
        .findMany({
          where: { ecriture: { tenantId, exerciceId: exId, statut: 'VALIDEE' } },
          include: { compte: { select: { id: true, numeroCompte: true, libelle: true, classe: true } } },
        })
        .catch(() => []);

      const map = new Map<string, BalanceAccountItem>();
      for (const l of lignes || []) {
        const num = String(l.compte?.numeroCompte || '');
        if (!num) continue;
        const curr = map.get(num) || {
          compteId: l.compte?.id || num,
          numero: num,
          intitule: l.compte?.libelle || num,
          classe: Number(l.compte?.classe || num.charAt(0) || 0),
          totalDebit: 0,
          totalCredit: 0,
          soldeDebiteur: 0,
          soldeCrediteur: 0,
        };
        curr.totalDebit += Number(l.montantDebit || 0);
        curr.totalCredit += Number(l.montantCredit || 0);
        curr.soldeDebiteur = Math.max(0, curr.totalDebit - curr.totalCredit);
        curr.soldeCrediteur = Math.max(0, curr.totalCredit - curr.totalDebit);
        map.set(num, curr);
      }
      return Array.from(map.values());
    };

    const [balN, balN1] = await Promise.all([buildBalance(exN.id), buildBalance(exN1?.id)]);
    const resSn = computeResultatSN(balN, balN1);
    const bilanSn = computeBilanSN(balN, balN1, resSn.mapN.XI || 0, resSn.mapN1.XI || 0);

    const actifImmobilise = bilanSn.mapN.AZ?.net || 0;
    const actifCirculant = bilanSn.mapN.BK?.net || 0;
    const tresorerieActif = bilanSn.mapN.BT?.net || 0;
    const totalActif = bilanSn.mapN.BZ?.net || 0;
    const capitauxPropres = bilanSn.mapN.CP?.net || 0;
    const dettesFinancieres = bilanSn.mapN.DD?.net || 0;
    const passifCirculant = bilanSn.mapN.DP?.net || 0;
    const tresoreriePassif = bilanSn.mapN.DT?.net || 0;
    const totalPassif = bilanSn.mapN.DZ?.net || 0;

    const isDu = Number(
      liasse?.exerciceFiscal?.calculIs?.isFinalDu ??
        liasse?.exerciceFiscal?.calculIs?.isNetDu ??
        Math.abs(resSn.mapN.RS || 0),
    );
    const incorp = bilanSn.mapN.AD || { brut: 0, amort: 0, net: 0 };
    const corp = bilanSn.mapN.AI || { brut: 0, amort: 0, net: 0 };
    const circBrut = bilanSn.mapN.BK?.brut || 0;
    const circAmort = bilanSn.mapN.BK?.amort || 0;
    const tresoBrut = bilanSn.mapN.BT?.brut || 0;
    const tresoAmort = bilanSn.mapN.BT?.amort || 0;

    return {
      source: 'M3_COMPTABILITE',
      comptaExerciceId: exN.id,
      actifImmobilise,
      totalActifImmobilise: actifImmobilise,
      actifCirculant,
      totalActifCirculant: actifCirculant,
      tresorerieActif,
      totalActif,
      totalBilan: totalActif,
      capitauxPropres,
      dettesFinancieres,
      passifCirculant,
      tresoreriePassif,
      totalPassif,
      chiffreAffaires: resSn.mapN.XB || 0,
      margeCommerciale: resSn.mapN.XA || 0,
      valeurAjoutee: resSn.mapN.XC || 0,
      ebe: resSn.mapN.XD || 0,
      resultatExploitation: resSn.mapN.XE || 0,
      resultatFinancier: resSn.mapN.XF || 0,
      resultatHao: resSn.mapN.XH || 0,
      impotIs: Math.abs(resSn.mapN.RS || 0),
      isDu,
      resultatNet: resSn.mapN.XI || 0,
      resultatComptable: resSn.mapN.XI || 0,
      bilanSynthese: {
        incorporelles: incorp,
        corporelles: corp,
        actifCirculant: { brut: circBrut, amort: circAmort, net: actifCirculant },
        tresorerieActif: { brut: tresoBrut, amort: tresoAmort, net: tresorerieActif },
      },
      postesBilan: bilanSn.postes,
      postesResultat: resSn.postes,
    };
  }

  async getLiasseByExercice(exerciceId: string) {
    const liasse = await (this.prisma as any).taxLiasseFiscale.findUnique({
      where: { taxExerciceFiscalId: exerciceId },
      include: {
        exerciceFiscal: {
          include: {
            contribuable: true,
            calculIs: true,
            retraitements: true,
          },
        },
        annexes: true,
      },
    });
    if (!liasse) return null;
    const chiffres = await this.computeChiffresM3(liasse);
    return { ...liasse, ...(chiffres ? { chiffres } : {}) };
  }

  async genererLiasse(exerciceId: string, systeme: 'SYSTEME_NORMAL' | 'SMT' = 'SYSTEME_NORMAL') {
    const ex = await (this.prisma as any).taxExerciceFiscal.findUnique({
      where: { id: exerciceId },
      include: { calculIs: true },
    });
    if (!ex) {
      throw new NotFoundException('Exercice fiscal introuvable.');
    }

    const anneeCloture = new Date(ex.dateFin).getFullYear();
    const dateLimite = new Date(`${anneeCloture + 1}-04-30`); // 30 avril

    const liasse = await (this.prisma as any).taxLiasseFiscale.upsert({
      where: { taxExerciceFiscalId: exerciceId },
      update: {
        typeSystemeComptable: systeme,
        dateLimiteDepot: dateLimite,
        statut: 'GENEREE',
      },
      create: {
        taxExerciceFiscalId: exerciceId,
        typeSystemeComptable: systeme,
        dateLimiteDepot: dateLimite,
        statut: 'GENEREE',
        valideParCabinet: false,
      },
      include: {
        exerciceFiscal: {
          include: {
            calculIs: true,
            retraitements: true,
            contribuable: true,
          },
        },
        annexes: true,
      },
    });

    const chiffres = await this.computeChiffresM3(liasse);
    return { ...liasse, ...(chiffres ? { chiffres } : {}) };
  }

  /**
   * Règle EF-026 : Validation par le cabinet comptable (Espace Cabinet M6)
   */
  async validerParCabinet(liasseId: string) {
    const liasse = await (this.prisma as any).taxLiasseFiscale.findUnique({
      where: { id: liasseId },
    });
    if (!liasse) {
      throw new NotFoundException('Dossier de liasse fiscale introuvable.');
    }

    return (this.prisma as any).taxLiasseFiscale.update({
      where: { id: liasseId },
      data: {
        valideParCabinet: true,
        statut: 'VALIDEE',
      },
    });
  }

  async marquerDeposee(liasseId: string) {
    return (this.prisma as any).taxLiasseFiscale.update({
      where: { id: liasseId },
      data: { statut: 'DEPOSEE' },
    });
  }

  async ajouterAnnexe(liasseId: string, typeAnnexe: string, documentUrl: string) {
    return (this.prisma as any).taxLiasseFiscaleAnnexe.create({
      data: {
        taxLiasseFiscaleId: liasseId,
        typeAnnexe,
        documentUrl,
      },
    });
  }
}
