import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class CreateFixedAssetDto {
  @ApiProperty({ example: 'Serveur Dell PowerEdge T550' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional({ example: 'IMM-0001' })
  @IsString()
  @IsOptional()
  code?: string;

  @ApiPropertyOptional({
    enum: [
      'INCORPORELLE',
      'TERRAIN',
      'BATIMENT',
      'MATERIEL_OUTILLAGE',
      'MATERIEL_BUREAU_INFO',
      'MATERIEL_TRANSPORT',
      'FINANCIERE',
    ],
    default: 'MATERIEL_BUREAU_INFO',
  })
  @IsIn([
    'INCORPORELLE',
    'TERRAIN',
    'BATIMENT',
    'MATERIEL_OUTILLAGE',
    'MATERIEL_BUREAU_INFO',
    'MATERIEL_TRANSPORT',
    'FINANCIERE',
  ])
  @IsOptional()
  category?: string;

  @ApiProperty({ example: '2026-01-15' })
  @IsDateString()
  @IsNotEmpty()
  acquisitionDate: string;

  @ApiPropertyOptional({ example: '2026-01-15' })
  @IsDateString()
  @IsOptional()
  serviceDate?: string;

  @ApiProperty({ example: 2500000 })
  @IsNumber()
  @Min(1)
  acquisitionValue: number;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  residualValue?: number;

  @ApiPropertyOptional({ example: 5, default: 5 })
  @IsInt()
  @Min(1)
  @Max(50)
  @IsOptional()
  usefulLifeYears?: number;

  @ApiPropertyOptional({ enum: ['LINEAIRE', 'DEGRESSIF', 'NON_AMORTISSABLE'], default: 'LINEAIRE' })
  @IsIn(['LINEAIRE', 'DEGRESSIF', 'NON_AMORTISSABLE'])
  @IsOptional()
  depreciationMethod?: string;

  @ApiPropertyOptional({ example: '244200' })
  @IsString()
  @IsOptional()
  assetAccount?: string;

  @ApiPropertyOptional({ example: '284400' })
  @IsString()
  @IsOptional()
  depreciationAccount?: string;

  @ApiPropertyOptional({ example: '681300' })
  @IsString()
  @IsOptional()
  expenseAccount?: string;

  @ApiPropertyOptional({ example: 'Siège Cotonou — Salle Serveur' })
  @IsString()
  @IsOptional()
  location?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  serialNumber?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  supplierName?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}

export class UpdateFixedAssetDto {
  @ApiPropertyOptional({ example: 'Serveur Dell PowerEdge T550' })
  @IsString()
  @IsOptional()
  name?: string;

  @ApiPropertyOptional({ example: 'Siège Cotonou — Salle Serveur' })
  @IsString()
  @IsOptional()
  location?: string;

  @ApiPropertyOptional({ example: 'SN-2026-9981' })
  @IsString()
  @IsOptional()
  serialNumber?: string;

  @ApiPropertyOptional({ example: 'TechBénin SARL' })
  @IsString()
  @IsOptional()
  supplierName?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}

export class DisposeFixedAssetDto {
  @ApiProperty({ example: '2026-11-30' })
  @IsDateString()
  @IsNotEmpty()
  disposalDate: string;

  @ApiProperty({ example: 500000, description: 'Prix de cession HT (0 si mise au rebut)' })
  @IsNumber()
  @Min(0)
  disposalAmount: number;

  @ApiPropertyOptional({ enum: ['DISPOSED', 'SCRAPPED'], default: 'DISPOSED' })
  @IsIn(['DISPOSED', 'SCRAPPED'])
  @IsOptional()
  mode?: 'DISPOSED' | 'SCRAPPED';

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}

export class PostAnnualDepreciationsDto {
  @ApiProperty({ example: 2026 })
  @IsInt()
  @Min(2000)
  @Max(2100)
  fiscalYear: number;
}
