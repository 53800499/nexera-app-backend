import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { IntegrationEventBus } from '../../../shared/events/integration-event.bus';

@Injectable()
export class AutresTaxesService {
  private readonly logger = new Logger(AutresTaxesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly integrationBus?: IntegrationEventBus,
  ) {}

  calculerPatente(chiffreAffaires: number, zoneAdministrative = '1ère zone') {
    // CGI Bénin 2026 Art. 202 :
    // 1ère zone : 70 000 FCFA si CA <= 1 milliard, puis +10 000 FCFA par milliard supplémentaire ou fraction
    // 2ème zone : 60 000 FCFA si CA <= 1 milliard, puis +10 000 FCFA par milliard supplémentaire ou fraction
    const isZone1 = zoneAdministrative.includes('1');
    const tarifBase = isZone1 ? 70000 : 60000;
    const trancheBase = 1000000000; // 1 milliard

    let droitFixe = tarifBase;
    if (chiffreAffaires > trancheBase) {
      const excedent = chiffreAffaires - trancheBase;
      const nbMilliardsSup = Math.ceil(excedent / trancheBase);
      droitFixe += nbMilliardsSup * 10000;
    }

    return {
      chiffreAffaires,
      zoneAdministrative,
      tarifBase,
      montantTotalPatente: droitFixe,
      dateLimitePaiement: '30 avril',
      referenceLegale: 'CGI Bénin 2026, Art. 202 à 205',
    };
  }

  async getDeclarationsGeneriques(taxContribuableId: string, taxTypeCode?: string) {
    const list = await (this.prisma as any).taxDeclarationGenerique.findMany({
      where: {
        taxContribuableId,
        ...(taxTypeCode ? { taxType: { code: taxTypeCode } } : {}),
      },
      include: {
        taxType: true,
        baremeApplique: true,
        lignes: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const now = new Date();
    return list.map((d: any) => {
      if (
        d.statut !== 'PAYEE' &&
        d.statut !== 'DECLAREE' &&
        d.dateLimiteLegale &&
        new Date(d.dateLimiteLegale) < now
      ) {
        return { ...d, statut: 'EN_RETARD' };
      }
      return d;
    });
  }

  async creerDeclarationGenerique(data: {
    taxContribuableId: string;
    taxTypeId: string;
    periodeOuExercice: string;
    baseImposable?: number;
    montantCalcule: number;
    dateLimiteLegale: string;
    libelleLigne?: string;
  }) {
    return (this.prisma as any).taxDeclarationGenerique.create({
      data: {
        taxContribuableId: data.taxContribuableId,
        taxTypeId: data.taxTypeId,
        periodeOuExercice: data.periodeOuExercice,
        baseImposable: data.baseImposable,
        montantCalcule: data.montantCalcule,
        dateLimiteLegale: new Date(data.dateLimiteLegale),
        statut: 'BROUILLON',
        ...(data.libelleLigne
          ? {
              lignes: {
                create: [
                  {
                    libelle: data.libelleLigne,
                    montant: data.montantCalcule,
                  },
                ],
              },
            }
          : {}),
      },
      include: {
        taxType: true,
        lignes: true,
      },
    });
  }

  async validerDeclaration(id: string) {
    const updated = await (this.prisma as any).taxDeclarationGenerique.update({
      where: { id },
      data: { statut: 'VALIDEE' },
      include: {
        taxType: true,
        contribuable: true,
        lignes: true,
      },
    });

    const tenantId = updated.contribuable?.tenantId;
    const montant = Math.round(Number(updated.montantCalcule || 0) * 100) / 100;
    const codeTaxe = updated.taxType?.code || 'TAXE';

    if (this.integrationBus && tenantId && montant > 0) {
      try {
        await this.integrationBus.publish({
          eventName: 'fiscalite.autre_taxe.validee',
          tenantId,
          occurredAt: new Date(),
          payload: {
            declarationId: updated.id,
            codeTaxe,
            periode: updated.periodeOuExercice,
            codeJournal: 'OD',
            montantTotal: montant,
            reference: `TAX-${codeTaxe}-${updated.periodeOuExercice}`,
            libelle: `Constatation ${updated.taxType?.libelle || codeTaxe} (${updated.periodeOuExercice})`,
            dateEcriture: updated.dateLimiteLegale || new Date(),
            lignes: [
              {
                compteNumero: '641',
                libelleLigne: `${updated.taxType?.libelle || codeTaxe} - ${updated.periodeOuExercice}`,
                montantDebit: montant,
                montantCredit: 0,
              },
              {
                compteNumero: '442',
                libelleLigne: `État, ${updated.taxType?.libelle || codeTaxe} à payer (${updated.periodeOuExercice})`,
                montantDebit: 0,
                montantCredit: montant,
              },
            ],
          },
        });
      } catch (e: any) {
        this.logger.error(`Erreur publication fiscalite.autre_taxe.validee: ${e.message}`);
      }
    }

    return updated;
  }

  async declarerDeclaration(id: string) {
    return (this.prisma as any).taxDeclarationGenerique.update({
      where: { id },
      data: { statut: 'DECLAREE' },
      include: {
        taxType: true,
        lignes: true,
      },
    });
  }

  async marquerPayee(id: string) {
    const updated = await (this.prisma as any).taxDeclarationGenerique.update({
      where: { id },
      data: { statut: 'PAYEE' },
      include: {
        taxType: true,
        contribuable: true,
        lignes: true,
      },
    });

    const tenantId = updated.contribuable?.tenantId;
    const montant = Math.round(Number(updated.montantCalcule || 0) * 100) / 100;
    const codeTaxe = updated.taxType?.code || 'TAXE';

    if (this.integrationBus && tenantId && montant > 0) {
      try {
        await this.integrationBus.publish({
          eventName: 'fiscalite.autre_taxe.payee',
          tenantId,
          occurredAt: new Date(),
          payload: {
            declarationId: updated.id,
            codeTaxe,
            periode: updated.periodeOuExercice,
            codeJournal: 'BQ',
            montantTotal: montant,
            reference: `PAY-${codeTaxe}-${updated.periodeOuExercice}`,
            libelle: `Règlement ${updated.taxType?.libelle || codeTaxe} (${updated.periodeOuExercice})`,
            dateEcriture: new Date(),
            lignes: [
              {
                compteNumero: '442',
                libelleLigne: `Règlement ${updated.taxType?.libelle || codeTaxe} (${updated.periodeOuExercice})`,
                montantDebit: montant,
                montantCredit: 0,
              },
              {
                compteNumero: '5211',
                libelleLigne: `Paiement bancaire ${updated.taxType?.libelle || codeTaxe}`,
                montantDebit: 0,
                montantCredit: montant,
              },
            ],
          },
        });
      } catch (e: any) {
        this.logger.error(`Erreur publication fiscalite.autre_taxe.payee: ${e.message}`);
      }
    }

    return updated;
  }

  async supprimerDeclaration(id: string) {
    await (this.prisma as any).taxDeclarationGenerique.delete({
      where: { id },
    });
    return { success: true, message: 'Déclaration générique supprimée avec succès.' };
  }
}

