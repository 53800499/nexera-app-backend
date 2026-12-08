import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { MigrationEcritureInput, MigrationService } from './migration.service';

@ApiTags('compta-migration')
@ApiBearerAuth('access-token')
@Controller('compta/migration')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MigrationController {
  constructor(private readonly migrationService: MigrationService) {}

  @Post('simuler')
  @Permissions('compta.write')
  @ApiOperation({ summary: 'Simuler l’importation de la base comptable / historique FEC (UC-19 EF-074)' })
  async simuler(
    @Request() req: any,
    @Body()
    dto: {
      exerciceId: string;
      exerciceHistoriqueClos: boolean;
      logicielSource?: string;
      ecritures: MigrationEcritureInput[];
    },
  ) {
    const tenantId = req.user?.tenantId || req.tenantId;
    const userId = req.user?.id || req.user?.userId || req.user?.sub;
    return this.migrationService.simulerMigration(tenantId, dto, userId);
  }

  @Post('appliquer/:jobId')
  @Permissions('compta.cloture.manage')
  @ApiOperation({ summary: 'Appliquer définitivement un job de migration simulé (UC-19 EF-075)' })
  async appliquer(@Request() req: any, @Param('jobId') jobId: string) {
    const tenantId = req.user?.tenantId || req.tenantId;
    const userId = req.user?.id || req.user?.userId || req.user?.sub;
    return this.migrationService.appliquerMigration(tenantId, jobId, userId);
  }

  @Get('jobs')
  @Permissions('compta.read')
  @ApiOperation({ summary: 'Lister les jobs de migration effectués' })
  async listJobs(@Request() req: any) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.migrationService.listJobs(tenantId);
  }

  @Get('export')
  @Permissions('compta.fec.export')
  @ApiOperation({ summary: 'Exporter la base comptable complète (portabilité UC-19 EF-077)' })
  async exporterBase(@Request() req: any, @Query('exerciceId') exerciceId?: string) {
    const tenantId = req.user?.tenantId || req.tenantId;
    return this.migrationService.exporterBaseComplete(tenantId, exerciceId);
  }
}
