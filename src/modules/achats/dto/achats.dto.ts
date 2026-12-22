import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateSupplierDto {
  @ApiProperty({ example: 'SOBEBRA SA' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiPropertyOptional({ example: 'FRN-0001' })
  @IsString()
  @IsOptional()
  code?: string;

  @ApiPropertyOptional({ example: '3201800123456', description: 'IFU à 13 chiffres' })
  @IsString()
  @IsOptional()
  ifu?: string;

  @ApiPropertyOptional({ example: 'RB/COT/18 B 12345' })
  @IsString()
  @IsOptional()
  rccm?: string;

  @ApiPropertyOptional({ example: 'facturation@fournisseur.bj' })
  @IsString()
  @IsOptional()
  email?: string;

  @ApiPropertyOptional({ example: '+229 01 97 00 00 00' })
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiPropertyOptional({ example: 'Cotonou, Akpakpa' })
  @IsString()
  @IsOptional()
  address?: string;

  @ApiPropertyOptional({ example: 'BJ', default: 'BJ' })
  @IsString()
  @IsOptional()
  country?: string;

  @ApiPropertyOptional({
    enum: ['MARCHANDISES', 'SERVICES', 'TRAVAUX', 'IMMOBILISATIONS', 'AUTRE'],
    default: 'MARCHANDISES',
  })
  @IsIn(['MARCHANDISES', 'SERVICES', 'TRAVAUX', 'IMMOBILISATIONS', 'AUTRE'])
  @IsOptional()
  category?: string;

  @ApiPropertyOptional({ example: '401100', default: '401100' })
  @IsString()
  @IsOptional()
  compteComptable?: string;

  @ApiPropertyOptional({ example: 30, default: 30 })
  @IsInt()
  @Min(0)
  @IsOptional()
  paymentTermDays?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  bankIban?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  name?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  ifu?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  rccm?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  email?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  address?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  country?: string;

  @ApiPropertyOptional({
    enum: ['MARCHANDISES', 'SERVICES', 'TRAVAUX', 'IMMOBILISATIONS', 'AUTRE'],
  })
  @IsIn(['MARCHANDISES', 'SERVICES', 'TRAVAUX', 'IMMOBILISATIONS', 'AUTRE'])
  @IsOptional()
  category?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  compteComptable?: string;

  @ApiPropertyOptional()
  @IsInt()
  @Min(0)
  @IsOptional()
  paymentTermDays?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  bankIban?: string;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}

export class CreatePurchaseInvoiceLineDto {
  @ApiProperty({ example: 'Achat marchandises lot A' })
  @IsString()
  @IsNotEmpty()
  description: string;

  @ApiProperty({ example: 10 })
  @IsNumber()
  @Min(0.001)
  quantity: number;

  @ApiProperty({ example: 25000 })
  @IsNumber()
  @Min(0)
  unitPriceHt: number;

  @ApiPropertyOptional({ example: 18, default: 18 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  tvaRate?: number;

  @ApiPropertyOptional({ example: '601100', default: '601100' })
  @IsString()
  @IsOptional()
  accountNumber?: string;
}

export class CreatePurchaseInvoiceDto {
  @ApiProperty()
  @IsUUID()
  @IsNotEmpty()
  supplierId: string;

  @ApiProperty({ example: 'FAC-FRN-2026-089' })
  @IsString()
  @IsNotEmpty()
  supplierInvoiceRef: string;

  @ApiProperty({ example: '2026-03-15' })
  @IsDateString()
  @IsNotEmpty()
  issueDate: string;

  @ApiPropertyOptional({ example: '2026-04-14' })
  @IsDateString()
  @IsOptional()
  dueDate?: string;

  @ApiPropertyOptional({
    enum: ['BIENS', 'SERVICES', 'TRAVAUX', 'FRAIS_GENERAUX'],
    default: 'BIENS',
  })
  @IsIn(['BIENS', 'SERVICES', 'TRAVAUX', 'FRAIS_GENERAUX'])
  @IsOptional()
  nature?: string;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  tvaDeductible?: boolean;

  @ApiPropertyOptional({ description: 'Appliquer la retenue AIB opérée (CGI Art. 132)', default: true })
  @IsBoolean()
  @IsOptional()
  applyAib?: boolean;

  @ApiPropertyOptional({ description: 'Taux AIB explicite (0, 1, 3 ou 5). Calculé automatiquement si omis.' })
  @IsNumber()
  @Min(0)
  @IsOptional()
  aibRate?: number;

  @ApiPropertyOptional({ default: 'XOF' })
  @IsString()
  @IsOptional()
  currency?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;

  @ApiProperty({ type: [CreatePurchaseInvoiceLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreatePurchaseInvoiceLineDto)
  lines: CreatePurchaseInvoiceLineDto[];
}

export class CreatePurchasePaymentDto {
  @ApiProperty({ example: '2026-03-20' })
  @IsDateString()
  @IsNotEmpty()
  paymentDate: string;

  @ApiProperty({ example: 150000 })
  @IsNumber()
  @Min(1)
  amount: number;

  @ApiProperty({
    enum: ['VIREMENT', 'CHEQUE', 'MOBILE_MONEY', 'ESPECES', 'CARTE'],
    default: 'VIREMENT',
  })
  @IsIn(['VIREMENT', 'CHEQUE', 'MOBILE_MONEY', 'ESPECES', 'CARTE'])
  method: string;

  @ApiPropertyOptional({ example: 'VIR-BOA-20260320' })
  @IsString()
  @IsOptional()
  reference?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  notes?: string;
}
