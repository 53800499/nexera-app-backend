import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AllowAuthenticated } from '../../common/decorators/allow-authenticated.decorator';
import { AchatsService } from './achats.service';
import {
  CreatePurchaseInvoiceDto,
  CreatePurchasePaymentDto,
  CreateSupplierDto,
  UpdateSupplierDto,
} from './dto/achats.dto';

@ApiTags('achats-fournisseurs')
@ApiBearerAuth('access-token')
@Controller('achats')
@AllowAuthenticated()
@UseGuards(JwtAuthGuard)
export class AchatsController {
  constructor(private readonly achatsService: AchatsService) {}

  @Get('synthese')
  @ApiOperation({ summary: 'Indicateurs KPI Achats, Dettes 401, TVA déductible & AIB opérée' })
  getSummary(@Request() req: { user: { tenantId: string } }) {
    return this.achatsService.getSummary(req.user.tenantId);
  }

  // --- FOURNISSEURS ---
  @Get('fournisseurs')
  @ApiOperation({ summary: 'Lister les fournisseurs (compte 401) avec solde dû' })
  listSuppliers(
    @Request() req: { user: { tenantId: string } },
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    return this.achatsService.listSuppliers(req.user.tenantId, {
      search,
      activeOnly: activeOnly === 'true',
    });
  }

  @Post('fournisseurs')
  @ApiOperation({ summary: 'Créer une fiche fournisseur' })
  createSupplier(
    @Request() req: { user: { tenantId: string } },
    @Body() dto: CreateSupplierDto,
  ) {
    return this.achatsService.createSupplier(req.user.tenantId, dto);
  }

  @Patch('fournisseurs/:id')
  @ApiOperation({ summary: 'Mettre à jour une fiche fournisseur' })
  updateSupplier(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
  ) {
    return this.achatsService.updateSupplier(req.user.tenantId, id, dto);
  }

  @Delete('fournisseurs/:id')
  @ApiOperation({ summary: 'Désactiver un fournisseur' })
  deactivateSupplier(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    return this.achatsService.deactivateSupplier(req.user.tenantId, id);
  }

  // --- FACTURES D'ACHAT ---
  @Get('factures')
  @ApiOperation({ summary: 'Lister les factures fournisseurs' })
  listInvoices(
    @Request() req: { user: { tenantId: string } },
    @Query('supplierId') supplierId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.achatsService.listPurchaseInvoices(req.user.tenantId, {
      supplierId,
      status,
      search,
    });
  }

  @Get('factures/:id')
  @ApiOperation({ summary: 'Consulter le détail d’une facture d’achat' })
  getInvoice(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    return this.achatsService.getPurchaseInvoice(req.user.tenantId, id);
  }

  @Post('factures')
  @ApiOperation({ summary: 'Enregistrer une nouvelle facture d’achat (brouillon)' })
  createInvoice(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Body() dto: CreatePurchaseInvoiceDto,
  ) {
    return this.achatsService.createPurchaseInvoice(
      req.user.tenantId,
      req.user.id || req.user.sub || null,
      dto,
    );
  }

  @Post('factures/:id/valider')
  @ApiOperation({
    summary: 'Valider définitivement une facture d’achat (Fiscalité TVA/AIB + Comptabilité ACH)',
  })
  validateInvoice(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('id') id: string,
  ) {
    return this.achatsService.validatePurchaseInvoice(
      req.user.tenantId,
      id,
      req.user.id || req.user.sub || null,
    );
  }

  @Post('factures/:id/annuler')
  @ApiOperation({ summary: 'Annuler une facture d’achat non réglée' })
  cancelInvoice(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    return this.achatsService.cancelPurchaseInvoice(req.user.tenantId, id);
  }

  @Post('factures/:id/entree-stock')
  @ApiOperation({ summary: 'Générer en 1 clic le bon d’entrée de stock (IN_SUPPLIER) depuis une facture d’achat validée' })
  generateStockReceipt(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('id') id: string,
  ) {
    return this.achatsService.generateStockReceipt(
      req.user.tenantId,
      id,
      req.user.id || req.user.sub || null,
    );
  }

  @Post('factures/:id/reglements')
  @ApiOperation({ summary: 'Enregistrer un règlement fournisseur (contrôle plafond espèces 100k)' })
  recordPayment(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('id') id: string,
    @Body() dto: CreatePurchasePaymentDto,
  ) {
    return this.achatsService.recordPayment(
      req.user.tenantId,
      id,
      req.user.id || req.user.sub || null,
      dto,
    );
  }
}
