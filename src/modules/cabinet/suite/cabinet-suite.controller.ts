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
import { AllowAuthenticated } from '../../../common/decorators/allow-authenticated.decorator';
import { CabinetSuiteService } from './cabinet-suite.service';

@ApiTags('cabinet-suite')
@ApiBearerAuth('access-token')
@Controller('cabinet/suite')
@UseGuards(JwtAuthGuard, PermissionsGuard, CabinetTenantGuard)
export class CabinetSuiteController {
  constructor(private readonly service: CabinetSuiteService) {}

  @Post('enter-own-workspace')
  @Permissions('cabinet.read')
  @ApiOperation({ summary: 'Basculer sur la gestion interne (Compta/Paie/Fiscalité) du cabinet lui-même' })
  enterOwnWorkspace(@Request() req: { user: { tenantId: string; id?: string; sub?: string; email?: string } }) {
    return this.service.enterOwnCabinetWorkspace(req.user.tenantId, req.user);
  }

  @Get('emecef-config')
  @Permissions('cabinet.read')
  getEmecefConfig(@Request() req: { user: { tenantId: string } }) {
    return this.service.getEmecefConfig(req.user.tenantId);
  }

  @Put('emecef-config')
  @Permissions('cabinet.read')
  upsertEmecefConfig(@Request() req: { user: { tenantId: string } }, @Body() body: any) {
    return this.service.upsertEmecefConfig(req.user.tenantId, body);
  }

  @Get('honoraires/balance-agee')
  @Permissions('cabinet.read')
  getHonorairesBalanceAgee(@Request() req: { user: { tenantId: string } }) {
    return this.service.getHonorairesBalanceAgee(req.user.tenantId);
  }

  @Post('honoraires/relancer-echues')
  @Permissions('cabinet.read')
  relancerHonorairesEchus(@Request() req: { user: { tenantId: string } }) {
    return this.service.relancerHonorairesEchus(req.user.tenantId);
  }

  @Get('groupes')
  @Permissions('cabinet.read')
  listGroupes(@Request() req: { user: { tenantId: string } }) {
    return this.service.listGroupes(req.user.tenantId);
  }

  @Post('groupes')
  @Permissions('cabinet.read')
  createGroupe(@Request() req: { user: { tenantId: string } }, @Body() body: any) {
    return this.service.createGroupe(req.user.tenantId, body);
  }

  @Post('groupes/:id/membres')
  @Permissions('cabinet.read')
  addGroupeMembre(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.service.addGroupeMembre(req.user.tenantId, id, body);
  }

  @Get('groupes/:id/consolidation')
  @Permissions('cabinet.read')
  getGroupeConsolidation(@Request() req: { user: { tenantId: string } }, @Param('id') id: string) {
    return this.service.getGroupeConsolidation(req.user.tenantId, id);
  }

  @Get('dossier-permanent')
  @Permissions('cabinet.read')
  listDossierPermanent(
    @Request() req: { user: { tenantId: string } },
    @Query('companyTenantId') companyTenantId?: string,
  ) {
    return this.service.listDossierPermanent(req.user.tenantId, companyTenantId);
  }

  @Post('dossier-permanent')
  @Permissions('cabinet.read')
  createDossierPermanentDoc(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Body() body: any,
  ) {
    return this.service.createDossierPermanentDoc(
      req.user.tenantId,
      req.user.id || req.user.sub || null,
      body,
    );
  }

  @Delete('dossier-permanent/:id')
  @Permissions('cabinet.read')
  deleteDossierPermanentDoc(@Request() req: { user: { tenantId: string } }, @Param('id') id: string) {
    return this.service.deleteDossierPermanentDoc(req.user.tenantId, id);
  }

  @Get('revision-notes')
  @Permissions('cabinet.read')
  listRevisionNotes(
    @Request() req: { user: { tenantId: string } },
    @Query('companyTenantId') companyTenantId: string,
    @Query('exerciceCode') exerciceCode?: string,
  ) {
    return this.service.listRevisionNotes(req.user.tenantId, companyTenantId, exerciceCode);
  }

  @Post('revision-notes')
  @Permissions('cabinet.read')
  upsertRevisionNote(
    @Request() req: { user: { tenantId: string; email?: string } },
    @Body() body: any,
  ) {
    return this.service.upsertRevisionNote(
      req.user.tenantId,
      req.user.email || 'Collaborateur Cabinet',
      body,
    );
  }

  @Get('rentabilite')
  @Permissions('cabinet.read')
  getRentabilite(@Request() req: { user: { tenantId: string } }) {
    return this.service.getRentabilite(req.user.tenantId);
  }

  @Get('juridique')
  @Permissions('cabinet.read')
  listAssemblees(
    @Request() req: { user: { tenantId: string } },
    @Query('companyTenantId') companyTenantId?: string,
  ) {
    return this.service.listAssemblees(req.user.tenantId, companyTenantId);
  }

  @Post('juridique')
  @Permissions('cabinet.read')
  createAssemblee(@Request() req: { user: { tenantId: string } }, @Body() body: any) {
    return this.service.createAssemblee(req.user.tenantId, body);
  }

  @Patch('juridique/:id')
  @Permissions('cabinet.read')
  updateAssemblee(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.service.updateAssemblee(req.user.tenantId, id, body);
  }

  @Post('dossiers/:companyTenantId/import-balance')
  @Permissions('cabinet.read')
  importBalanceReprise(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('companyTenantId') companyTenantId: string,
    @Body() body: any,
  ) {
    return this.service.importBalanceReprise(
      req.user.tenantId,
      companyTenantId,
      req.user.id || req.user.sub || null,
      body,
    );
  }
}

@ApiTags('cabinet-invitations-public')
@Controller()
export class PublicCabinetInviteController {
  constructor(private readonly service: CabinetSuiteService) {}

  @Get('public/cabinet-invitations/:token')
  @ApiOperation({ summary: 'Récupérer les informations de pré-remplissage d’une invitation cabinet' })
  getPublicInvitation(@Param('token') token: string) {
    return this.service.getPublicInvitation(token);
  }

  @Post('cabinet/invitations/accept')
  @ApiBearerAuth('access-token')
  @AllowAuthenticated()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Accepter une invitation cabinet après création du compte entreprise' })
  acceptInvitation(
    @Request() req: { user: { tenantId: string } },
    @Body() body: { token: string },
  ) {
    return this.service.acceptInvitation(req.user.tenantId, body.token);
  }
}
