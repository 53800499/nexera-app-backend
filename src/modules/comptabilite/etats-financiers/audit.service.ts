import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Enregistrer une trace d'audit comptable
   */
  async tracer(
    tenantId: string,
    categorie: string,
    action: string,
    acteurId: string,
    options?: {
      entiteType?: string;
      entiteId?: string;
      detailsJson?: any;
    },
  ) {
    return (this.prisma as any).comptaJournalAudit.create({
      data: {
        tenantId,
        categorie,
        action,
        acteurId,
        entiteType: options?.entiteType || null,
        entiteId: options?.entiteId || null,
        detailsJson: options?.detailsJson || null,
      },
    });
  }

  /**
   * UC-20 : Consulter le journal d'audit
   */
  async getJournalAudit(
    tenantId: string,
    filters: {
      categorie?: string;
      action?: string;
      entiteType?: string;
      dateDebut?: string;
      dateFin?: string;
      limite?: number;
    },
  ) {
    if (!tenantId) return [];
    const where: any = { tenantId };
    if (filters.categorie) where.categorie = filters.categorie;
    if (filters.action) where.action = { contains: filters.action, mode: 'insensitive' };
    if (filters.entiteType) where.entiteType = filters.entiteType;
    if (filters.dateDebut || filters.dateFin) {
      where.horodatage = {};
      if (filters.dateDebut) where.horodatage.gte = new Date(filters.dateDebut);
      if (filters.dateFin) where.horodatage.lte = new Date(filters.dateFin);
    }

    const logs = await (this.prisma as any).comptaJournalAudit.findMany({
      where,
      orderBy: { horodatage: 'desc' },
      take: filters.limite || 100,
    });

    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const userIds: string[] = Array.from(
      new Set<string>(
        logs
          .map((l: any) => l.acteurId)
          .filter((id: any): id is string => typeof id === 'string' && uuidRegex.test(id)),
      ),
    );

    const userMap = new Map<string, { nom: string; email: string }>();
    if (userIds.length > 0) {
      const users = await this.prisma.user
        .findMany({
          where: { id: { in: userIds } },
          select: { id: true, firstName: true, lastName: true, email: true },
        })
        .catch(() => []);
      for (const u of users) {
        const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
        userMap.set(u.id, {
          nom: fullName || u.email,
          email: u.email,
        });
      }
    }

    return logs.map((l: any) => {
      const u = userMap.get(l.acteurId);
      return {
        ...l,
        acteurNom: u?.nom ?? null,
        acteurEmail: u?.email ?? null,
      };
    });
  }
}
