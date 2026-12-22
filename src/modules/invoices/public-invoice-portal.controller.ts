import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import * as crypto from 'crypto';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AllowAuthenticated } from '../../common/decorators/allow-authenticated.decorator';

function getPortalSecret(): string {
  return process.env.JWT_SECRET || 'nexera-portal-fallback-secret';
}

function signPortalToken(payload: { invoiceId: string; tenantId: string; exp: number }): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPortalSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

function verifyPortalToken(
  token: string,
): { invoiceId: string; tenantId: string; exp: number } | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto
    .createHmac('sha256', getPortalSecret())
    .update(data)
    .digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed?.invoiceId || !parsed?.tenantId || !parsed?.exp) return null;
    if (Date.now() > Number(parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

@ApiTags('invoices-portal')
@Controller()
export class PublicInvoicePortalController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('invoices/:id/portal-link')
  @ApiBearerAuth('access-token')
  @AllowAuthenticated()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Générer un lien sécurisé de Portail Client externe (valide 30 jours)' })
  async generatePortalLink(
    @Request() req: { user: { tenantId: string } },
    @Param('id') id: string,
  ) {
    const invoice = await (this.prisma as any).invoice.findFirst({
      where: { id, tenantId: req.user.tenantId },
      select: { id: true, number: true },
    });
    if (!invoice) {
      throw new NotFoundException('Facture introuvable.');
    }

    const exp = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const token = signPortalToken({
      invoiceId: invoice.id,
      tenantId: req.user.tenantId,
      exp,
    });

    return {
      success: true,
      token,
      portalPath: `/portail-client/${token}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  @Get('public/portal/factures/:token')
  @ApiOperation({ summary: 'Consulter une facture via le Portail Client externe (sans compte ERP)' })
  async getPublicInvoice(@Param('token') token: string) {
    const verified = verifyPortalToken(token);
    if (!verified) {
      throw new BadRequestException(
        'Ce lien de portail client est invalide ou a expiré. Demandez un nouveau lien à votre fournisseur.',
      );
    }

    const [invoice, tenant] = await Promise.all([
      (this.prisma as any).invoice.findFirst({
        where: { id: verified.invoiceId, tenantId: verified.tenantId },
        include: {
          client: { select: { name: true, email: true, phone: true, taxId: true } },
          lines: { orderBy: { position: 'asc' } },
          payments: { orderBy: { paidAt: 'desc' } },
        },
      }),
      (this.prisma as any).tenant.findUnique({
        where: { id: verified.tenantId },
        select: { name: true, legalName: true, taxId: true, email: true, phone: true },
      }),
    ]);

    if (!invoice) {
      throw new NotFoundException('Facture introuvable.');
    }

    const totalTtc = Number(invoice.totalTtc || 0);
    const amountPaid = Number(invoice.amountPaid || 0);

    return {
      company: {
        name: tenant?.legalName || tenant?.name || 'Entreprise',
        ifu: tenant?.taxId || null,
        email: tenant?.email || null,
        phone: tenant?.phone || null,
      },
      invoice: {
        number: invoice.number,
        status: invoice.status,
        issueDate: invoice.issueDate,
        dueDate: invoice.dueDate,
        currency: invoice.currency || 'XOF',
        totalHt: Number(invoice.totalHt || 0),
        totalTax: Number(invoice.totalTax || 0),
        totalTtc,
        amountPaid,
        remainingAmount: Math.max(0, totalTtc - amountPaid),
        notes: invoice.notes || null,
        mecefCode: invoice.mecefCode || null,
        client: invoice.client,
        lines: (invoice.lines || []).map((l: any) => ({
          description: l.description,
          quantity: Number(l.quantity || 0),
          unitPriceHt: Number(l.unitPriceHt || 0),
          taxRate: Number(l.taxRate || 0),
          lineTotalHt: Number(l.lineTotalHt || 0),
          lineTotalTtc: Number(l.lineTotalTtc || 0),
        })),
        payments: (invoice.payments || []).map((p: any) => ({
          paidAt: p.paidAt,
          amount: Number(p.amount || 0),
          method: p.method,
          reference: p.reference || null,
        })),
      },
    };
  }
}

