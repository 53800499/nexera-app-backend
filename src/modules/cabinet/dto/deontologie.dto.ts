import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CabinetDecisionConflit } from '@prisma/client';

export class CreateCabinetConflitInteretDto {
  @ApiProperty({ description: 'ID du mandat client concerné' })
  @IsUUID()
  @IsNotEmpty()
  cabinetClientMandatId: string;

  @ApiProperty({ example: 'Lien familial direct avec le directeur financier de l’entreprise cliente.' })
  @IsString()
  @IsNotEmpty()
  natureConflit: string;
}

export class ArbitrerCabinetConflitInteretDto {
  @ApiProperty({ enum: CabinetDecisionConflit, example: CabinetDecisionConflit.RETRAIT_DU_DOSSIER })
  @IsEnum(CabinetDecisionConflit)
  @IsNotEmpty()
  decision: CabinetDecisionConflit;

  @ApiPropertyOptional({ example: 'Réaffectation du dossier à un autre collaborateur senior.' })
  @IsString()
  @IsOptional()
  commentaireDecision?: string;
}

export class LogCabinetAccesSecretProDto {
  @ApiProperty({ description: 'ID du mandat client consulté' })
  @IsUUID()
  @IsNotEmpty()
  cabinetClientMandatId: string;

  @ApiProperty({ example: 'M4_RH_PAIE' })
  @IsString()
  @IsNotEmpty()
  moduleConsulte: string;

  @ApiPropertyOptional({ example: 'Revue des bulletins de paie et du cycle social' })
  @IsString()
  @IsOptional()
  actionRealisee?: string;
}


export class UpsertCabinetKycDossierDto {
  @ApiProperty()
  @IsUUID()
  @IsNotEmpty()
  cabinetClientMandatId: string;

  @ApiProperty({ example: 'M. Jean-Baptiste KPOSSA' })
  @IsString()
  @IsNotEmpty()
  dirigeantNom: string;

  @ApiPropertyOptional({ enum: ['CIP', 'CNI', 'PASSEPORT', 'CARTE_SEJOUR'], default: 'CIP' })
  @IsIn(['CIP', 'CNI', 'PASSEPORT', 'CARTE_SEJOUR'])
  @IsOptional()
  pieceIdentiteType?: string;

  @ApiPropertyOptional({ example: 'BJ-123456789' })
  @IsString()
  @IsOptional()
  pieceIdentiteNumero?: string;

  @ApiProperty({ example: 'Jean-Baptiste KPOSSA (70%), Amina KPOSSA (30%)' })
  @IsString()
  @IsNotEmpty()
  beneficiairesEffectifs: string;

  @ApiPropertyOptional({ example: '3201800123456' })
  @IsString()
  @IsOptional()
  ifuClient?: string;

  @ApiPropertyOptional({ example: 'RB/COT/19 B 24510' })
  @IsString()
  @IsOptional()
  rccmClient?: string;

  @ApiPropertyOptional({ enum: ['FAIBLE', 'MOYEN', 'ELEVE'], default: 'FAIBLE' })
  @IsIn(['FAIBLE', 'MOYEN', 'ELEVE'])
  @IsOptional()
  niveauRisqueLbcFt?: string;

  @ApiPropertyOptional({
    enum: ['A_COMPLETER', 'CONFORME', 'VIGILANCE_RENFORCEE', 'BLOQUE'],
    default: 'CONFORME',
  })
  @IsIn(['A_COMPLETER', 'CONFORME', 'VIGILANCE_RENFORCEE', 'BLOQUE'])
  @IsOptional()
  statutKyc?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}
