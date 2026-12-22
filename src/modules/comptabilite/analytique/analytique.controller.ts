import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { AnalytiqueService } from './analytique.service';

@ApiTags('compta-analytique')
@ApiBearerAuth('access-token')
@Controller('compta/analytique')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AnalytiqueController {
  constructor(private readonly service: AnalytiqueService) {}

  @Get('sections')
  @Permissions('compta.read')
  @ApiOperation({ summary: 'Lister les sections analytiques (projets, agences, chantiers, départements)' })
  listSections(@Request() req: any) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.service.listSections(tenantId);
  }

  @Post('sections')
  @Permissions('compta.write')
  @ApiOperation({ summary: 'Créer une section analytique' })
  createSection(
    @Request() req: any,
    @Body() body: { code: string; libelle: string; actif?: boolean },
  ) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.service.createSection(tenantId, body);
  }

  @Patch('sections/:id')
  @Permissions('compta.write')
  @ApiOperation({ summary: 'Modifier une section analytique' })
  updateSection(
    @Request() req: any,
    @Param('id') id: string,
    @Body() body: { code?: string; libelle?: string; actif?: boolean },
  ) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.service.updateSection(tenantId, id, body);
  }

  @Post('budgets')
  @Permissions('compta.write')
  @ApiOperation({ summary: 'Enregistrer ou mettre à jour le budget annuel (Produits & Charges) d’une section' })
  upsertBudget(
    @Request() req: any,
    @Body()
    body: {
      sectionAnalytiqueId: string;
      exerciceAnnee: number;
      axe?: string;
      budgetProduits: number;
      budgetCharges: number;
      notes?: string;
    },
  ) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.service.upsertBudget(tenantId, body);
  }

  @Get('tableau-bord')
  @Permissions('compta.read')
  @ApiOperation({ summary: 'Tableau de bord Analytique & Budgets (Prévu vs Réalisé par section)' })
  getTableauBord(@Request() req: any, @Query('annee') annee?: string) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.service.getTableauBord(tenantId, annee ? Number(annee) : undefined);
  }
}

