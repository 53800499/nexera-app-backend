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
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AllowAuthenticated } from '../../common/decorators/allow-authenticated.decorator';
import { ImmobilisationsService } from './immobilisations.service';
import {
  CreateFixedAssetDto,
  DisposeFixedAssetDto,
  PostAnnualDepreciationsDto,
  UpdateFixedAssetDto,
} from './dto/immobilisations.dto';

@ApiTags('immobilisations')
@ApiBearerAuth('access-token')
@Controller('immobilisations')
@AllowAuthenticated()
@UseGuards(JwtAuthGuard)
export class ImmobilisationsController {
  constructor(private readonly service: ImmobilisationsService) {}

  @Get('synthese')
  @ApiOperation({ summary: 'KPI Immobilisations : Valeur brute, Amortissements cumulés, VNC & dotation annuelle' })
  getSummary(@Request() req: { user: { tenantId: string } }) {
    return this.service.getSummary(req.user.tenantId);
  }

  @Get()
  @ApiOperation({ summary: 'Lister le registre des immobilisations avec plan d’amortissement' })
  list(
    @Request() req: { user: { tenantId: string } },
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('status') status?: string,
  ) {
    return this.service.listAssets(req.user.tenantId, { search, category, status });
  }

  @Post()
  @ApiOperation({ summary: 'Enregistrer une immobilisation et calculer son tableau d’amortissement' })
  create(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Body() dto: CreateFixedAssetDto,
  ) {
    return this.service.createAsset(
      req.user.tenantId,
      req.user.id || req.user.sub || null,
      dto,
    );
  }

  @Post('dotations/comptabiliser')
  @ApiOperation({ summary: 'Comptabiliser les dotations annuelles (OD 681 / 28x)' })
  postDepreciations(
    @Request() req: { user: { tenantId: string; id?: string; sub?: string } },
    @Body() dto: PostAnnualDepreciationsDto,
  ) {
    return this.service.postAnnualDepreciations(
      req.user.tenantId,
      req.user.id || req.user.sub || null,
      dto,
    );
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Modifier les métadonnées d’une fiche immobilisation (nom, localisation, n° série, fournisseur)' })
  update(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() dto: UpdateFixedAssetDto,
  ) {
    return this.service.updateAsset(req.user.tenantId, id, dto);
  }

  @Post(':id/ceder')
  @ApiOperation({ summary: 'Sortir une immobilisation de l’actif (cession ou mise au rebut)' })
  dispose(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
    @Body() dto: DisposeFixedAssetDto,
  ) {
    return this.service.disposeAsset(req.user.tenantId, id, dto);
  }
}
