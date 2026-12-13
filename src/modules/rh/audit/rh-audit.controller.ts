import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { Permissions } from '../../../common/decorators/permissions.decorator';
import { RhAuditService } from './rh-audit.service';

@ApiTags('rh-audit')
@ApiBearerAuth('access-token')
@Controller('rh/audit')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RhAuditController {
  constructor(private readonly auditService: RhAuditService) {}

  @Get()
  @Permissions('rh.read')
  @ApiOperation({
    summary: 'Consulter le journal d’audit RH & Paie',
    description:
      'Retourne les traces d’audit (créations, modifications, consultations de dossiers, validations paie) filtrées par entité ou type d’action.',
  })
  @ApiQuery({ name: 'entiteNom', required: false })
  @ApiQuery({ name: 'actionAudit', required: false })
  @ApiQuery({ name: 'limit', required: false, example: 100 })
  @ApiResponse({ status: 200, description: 'Journal d’audit RH' })
  findLogs(
    @Request() req: { user: { tenantId: string } },
    @Query('entiteNom') entiteNom?: string,
    @Query('actionAudit') actionAudit?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? Math.min(250, Math.max(1, parseInt(limit, 10) || 100)) : 100;
    return this.auditService.findLogs(req.user.tenantId, entiteNom, parsedLimit, actionAudit);
  }
}
