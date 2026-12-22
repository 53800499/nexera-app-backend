import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { CabinetTenantGuard } from '../../../common/guards/cabinet-tenant.guard';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { CabinetExpertEngineService } from './cabinet-expert-engine.service';

@ApiTags('cabinet-expert')
@ApiBearerAuth('access-token')
@Controller('cabinet/expert')
@UseGuards(JwtAuthGuard, PermissionsGuard, CabinetTenantGuard)
export class CabinetExpertEngineController {
  constructor(private readonly service: CabinetExpertEngineService) {}

  @Get(':companyTenantId/audit-controls')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Scanner automatique d’audit avant clôture (8 contrôles OHADA)' })
  runAuditControls(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Query('annee') annee?: string,
  ) {
    return this.service.runAuditControls(
      req.user.tenantId,
      companyTenantId,
      annee ? Number(annee) : undefined,
    );
  }

  @Get(':companyTenantId/passage-fiscal')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Tableau de passage résultat comptable -> résultat fiscal (IS)' })
  getPassageFiscal(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Query('annee') annee?: string,
  ) {
    return this.service.getPassageFiscal(
      req.user.tenantId,
      companyTenantId,
      annee ? Number(annee) : undefined,
    );
  }

  @Put(':companyTenantId/passage-fiscal')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Enregistrer / valider le tableau de passage fiscal (IS)' })
  savePassageFiscal(
    @Request() req: { user: { tenantId: string; email?: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.savePassageFiscal(
      req.user.tenantId,
      companyTenantId,
      req.user.email || 'Expert-Comptable',
      body,
    );
  }

  @Get(':companyTenantId/workpapers')
  @Permissions('cabinet.read')
  listWorkpapers(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Query('annee') annee?: string,
  ) {
    return this.service.listWorkpapers(
      req.user.tenantId,
      companyTenantId,
      annee ? Number(annee) : undefined,
    );
  }

  @Post(':companyTenantId/workpapers')
  @Permissions('cabinet.read')
  createWorkpaper(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.createWorkpaper(req.user.tenantId, companyTenantId, body);
  }

  @Patch('workpapers/:id')
  @Permissions('cabinet.read')
  updateWorkpaper(
    @Request() req: { user: { tenantId: string; email?: string } },
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.service.updateWorkpaper(
      req.user.tenantId,
      id,
      req.user.email || 'Collaborateur Cabinet',
      body,
    );
  }

  @Delete('workpapers/:id')
  @Permissions('cabinet.read')
  deleteWorkpaper(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    return this.service.deleteWorkpaper(req.user.tenantId, id);
  }

  @Get(':companyTenantId/dat-export')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Exporter le Dossier Annuel de Travail (DAT) complet' })
  getDatExport(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Query('annee') annee?: string,
  ) {
    return this.service.getDatExport(
      req.user.tenantId,
      companyTenantId,
      annee ? Number(annee) : undefined,
    );
  }

  @Get(':companyTenantId/attestations')
  @Permissions('cabinet.read')
  listAttestations(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
  ) {
    return this.service.listAttestations(req.user.tenantId, companyTenantId);
  }

  @Post(':companyTenantId/attestations')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Émettre une attestation officielle ONECCA/OHADA scellée SHA-256' })
  createAttestation(
    @Request() req: { user: { tenantId: string; email?: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.createAttestationScellee(
      req.user.tenantId,
      companyTenantId,
      req.user.email || 'Expert-Comptable',
      body,
    );
  }

  @Get(':companyTenantId/precompta')
  @Permissions('cabinet.read')
  listPiecesPrecompta(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
  ) {
    return this.service.listPiecesPrecompta(req.user.tenantId, companyTenantId);
  }

  @Post(':companyTenantId/precompta')
  @Permissions('cabinet.read')
  createPiecePrecompta(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.createPiecePrecompta(req.user.tenantId, companyTenantId, body);
  }

  @Post(':companyTenantId/precompta/:id/comptabiliser')
  @Permissions('cabinet.read')
  comptabiliserPiecePrecompta(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Param('id') id: string,
  ) {
    return this.service.comptabiliserPiecePrecompta(
      req.user.tenantId,
      companyTenantId,
      id,
      req.user.id || req.user.sub || null,
    );
  }

  @Post(':companyTenantId/cutoff/generer')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Générer une écriture de cut-off (CCA/PCA/FNP/FAE) + Extourne N+1' })
  generateCutoff(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.generateCutoffEcriture(
      req.user.tenantId,
      companyTenantId,
      req.user.id || req.user.sub || null,
      body,
    );
  }

  @Get(':companyTenantId/regles-bancaires')
  @Permissions('cabinet.read')
  listReglesBancaires(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
  ) {
    return this.service.listReglesBancaires(req.user.tenantId, companyTenantId);
  }

  @Post(':companyTenantId/regles-bancaires')
  @Permissions('cabinet.read')
  createRegleBancaire(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.createRegleBancaire(req.user.tenantId, companyTenantId, body);
  }

  @Delete('regles-bancaires/:id')
  @Permissions('cabinet.read')
  deleteRegleBancaire(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    return this.service.deleteRegleBancaire(req.user.tenantId, id);
  }

  @Post(':companyTenantId/lettrage-auto')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Lancer le lettrage automatique de masse sur 401/411' })
  runLettrageAuto(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
  ) {
    return this.service.runLettrageAutoMasse(req.user.tenantId, companyTenantId);
  }

  @Get(':companyTenantId/plaquette')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Plaquette de gestion (SIG, CAF, FR/BFR/TN) & Alerte OHADA Art. 664' })
  getPlaquette(
    @Request() req: { user: { tenantId: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Query('annee') annee?: string,
  ) {
    return this.service.getPlaquetteGestion(
      req.user.tenantId,
      companyTenantId,
      annee ? Number(annee) : undefined,
    );
  }
}
