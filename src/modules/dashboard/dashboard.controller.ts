import { Body, Controller, Get, Param, Post, Query, Request, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { Permissions } from '../../common/decorators/permissions.decorator';
import { DashboardService } from './dashboard.service';
import { DashboardQueryDto } from './dto/dashboard-query.dto';
import { CommercialDashboardResponseDto } from './dto/commercial-dashboard-response.dto';

@ApiTags('dashboard')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'JWT manquant ou invalide' })
@ApiForbiddenResponse({ description: 'Permission dashboard.read requise' })
@Controller('dashboard')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('commercial')
  @Permissions('dashboard.read')
  @ApiOperation({
    summary: 'Tableau de bord commercial',
    description: `**UC-08** — KPIs temps réel pour dirigeant et responsable commercial.

**Indicateurs :**
- CA HT période (factures émises hors brouillon/proforma)
- Variation % vs même période N-1
- Nombre de factures émises
- Montant impayés (OVERDUE)
- Taux conversion devis (CONVERTED / envoyés)
- Top 5 clients et articles (CA HT)
- Balance âgée (0-30j / 31-60j / 61-90j / +90j)
- Factures à échéance J+7 (SENT/PARTIAL)

**Période :** \`from\` + \`to\` (ISO date). Défaut = mois courant.`,
  })
  @ApiOkResponse({ type: CommercialDashboardResponseDto })
  getCommercial(
    @Query() query: DashboardQueryDto,
    @Request() req: { user: { tenantId: string } },
  ) {
    return this.dashboardService.getCommercialDashboard(
      req.user.tenantId,
      query,
    );
  }

  @Get('tresorerie')
  @Permissions('dashboard.read')
  @ApiOperation({
    summary: 'Trésorerie & Prévisionnel (Solde Classe 5, flux 30j et projection 30/60/90j)',
  })
  getTresorerie(@Request() req: { user: { tenantId: string } }) {
    return this.dashboardService.getTresorerieForecast(req.user.tenantId);
  }

  @Get('tresorerie/caisses')
  @Permissions('dashboard.read')
  @ApiOperation({ summary: 'Lister les sessions de Journal de Caisse & Mobile Money' })
  listCashSessions(@Request() req: { user: { tenantId: string } }) {
    return this.dashboardService.listCashSessions(req.user.tenantId);
  }

  @Post('tresorerie/caisses/ouvrir')
  @Permissions('dashboard.read')
  @ApiOperation({ summary: 'Ouvrir une session quotidienne de Caisse ou Portefeuille Mobile Money' })
  openCashSession(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Body()
    body: {
      codeCaisse: string;
      libelle: string;
      typeCompte?: 'CAISSE' | 'MOBILE_MONEY';
      operateur?: string;
      soldeOuverture?: number;
      notes?: string;
    },
  ) {
    return this.dashboardService.openCashSession(
      req.user.tenantId,
      req.user.id || req.user.sub || null,
      body,
    );
  }

  @Post('tresorerie/caisses/:id/mouvements')
  @Permissions('dashboard.read')
  @ApiOperation({ summary: 'Enregistrer une entrée ou sortie sur le journal de caisse / Mobile Money' })
  addCashMovement(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Param('id') id: string,
    @Body()
    body: {
      sens: 'ENTREE' | 'SORTIE';
      montant: number;
      libelle: string;
      reference?: string;
      mode?: string;
    },
  ) {
    return this.dashboardService.addCashMovement(
      req.user.tenantId,
      id,
      req.user.id || req.user.sub || null,
      body,
    );
  }

  @Post('tresorerie/caisses/:id/cloturer')
  @Permissions('dashboard.read')
  @ApiOperation({ summary: 'Clôturer la session de caisse avec comptage réel et calcul d’écart' })
  closeCashSession(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() body: { soldeReelCompte: number; notes?: string },
  ) {
    return this.dashboardService.closeCashSession(req.user.tenantId, id, body);
  }
}
