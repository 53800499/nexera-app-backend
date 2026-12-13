import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RhAuditAction } from '@prisma/client';

@Injectable()
export class RhAuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(params: {
    tenantId: string;
    utilisateurId?: string;
    entiteNom: string;
    entiteId?: string;
    actionAudit: RhAuditAction;
    champsModifiesJson?: any;
    adresseIp?: string;
    userAgent?: string;
  }) {
    try {
      return await this.prisma.rhJournalAudit.create({
        data: {
          tenantId: params.tenantId,
          utilisateurId: params.utilisateurId,
          entiteNom: params.entiteNom,
          entiteId: params.entiteId,
          actionAudit: params.actionAudit,
          champsModifiesJson: params.champsModifiesJson ?? null,
          adresseIp: params.adresseIp,
          userAgent: params.userAgent,
        },
      });
    } catch (error) {
      // Non-blocking audit failure logger
      console.error('Failed to write RH audit log:', error);
      return null;
    }
  }

  async findLogs(
    tenantId: string,
    entiteNom?: string,
    limit = 100,
    actionAudit?: string,
  ) {
    const logs = await this.prisma.rhJournalAudit.findMany({
      where: {
        tenantId,
        ...(entiteNom ? { entiteNom } : {}),
        ...(actionAudit ? { actionAudit: actionAudit as RhAuditAction } : {}),
      },
      orderBy: { dateAction: 'desc' },
      take: limit,
    });

    const userIds = Array.from(
      new Set(logs.map((l) => l.utilisateurId).filter((id): id is string => Boolean(id))),
    );
    const users =
      userIds.length > 0
        ? await this.prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, firstName: true, lastName: true },
          })
        : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    return logs.map((log) => ({
      ...log,
      utilisateur: log.utilisateurId ? userMap.get(log.utilisateurId) ?? null : null,
    }));
  }
}
