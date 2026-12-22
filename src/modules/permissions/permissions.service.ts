import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { CreatePermissionDto } from './dto/create-permission.dto';
import { UpdatePermissionDto } from './dto/update-permission.dto';

const NEW_MODULE_PERMISSIONS = [
  { code: 'achats.read', description: 'Consulter les fournisseurs (401) et factures d’achats' },
  { code: 'achats.write', description: 'Créer, valider et régler les factures d’achats & entrées stock' },
  { code: 'immobilisations.read', description: 'Consulter le registre des immobilisations et amortissements' },
  { code: 'immobilisations.write', description: 'Gérer les actifs, dotations OD (681/28x) et cessions' },
  { code: 'tresorerie.read', description: 'Consulter la trésorerie classe 5 et le prévisionnel 30/60/90j' },
  { code: 'tresorerie.write', description: 'Gérer le journal de caisse, Mobile Money et imports CSV/OFX' },
  { code: 'analytique.read', description: 'Consulter les sections analytiques et comparatifs budgétaires' },
  { code: 'analytique.write', description: 'Créer des sections analytiques et définir les budgets annuels' },
];

@Injectable()
export class PermissionsService {
  private corePermissionsEnsured = false;

  constructor(private prisma: PrismaService) {}

  private async ensureNewModulePermissions() {
    if (this.corePermissionsEnsured) return;
    try {
      await this.prisma.permission.createMany({
        data: NEW_MODULE_PERMISSIONS,
        skipDuplicates: true,
      });
      this.corePermissionsEnsured = true;
    } catch {
      // Ne bloque pas la lecture si concurrence au démarrage
    }
  }

  async create(dto: CreatePermissionDto) {
    const { code, description } = dto;

    // Vérifier que le code est unique
    const existingPermission = await this.prisma.permission.findUnique({
      where: { code },
    });

    if (existingPermission) {
      throw new BadRequestException('Permission code already exists');
    }

    return this.prisma.permission.create({
      data: {
        code,
        description,
      },
      select: {
        id: true,
        code: true,
        description: true,
      },
    });
  }

  async findAll() {
    await this.ensureNewModulePermissions();
    // Optimisation + sécurité multi-tenant : select strict (évite de charger les 1 129 liaisons role_permissions de tous les tenants)
    return this.prisma.permission.findMany({
      select: {
        id: true,
        code: true,
        description: true,
      },
      orderBy: { code: 'asc' },
    });
  }

  async findOne(id: string) {
    const permission = await this.prisma.permission.findUnique({
      where: { id },
      include: {
        roles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!permission) {
      throw new NotFoundException('Permission not found');
    }

    return permission;
  }

  async update(id: string, dto: UpdatePermissionDto) {
    const permission = await this.findOne(id);

    // Si le code change, vérifier qu'il est unique
    if (dto.code !== undefined && dto.code !== permission.code) {
      const existingPermission = await this.prisma.permission.findUnique({
        where: { code: dto.code },
      });

      if (existingPermission) {
        throw new BadRequestException('Permission code already exists');
      }
    }

    return this.prisma.permission.update({
      where: { id },
      data: dto,
      include: {
        roles: {
          include: {
            role: true,
          },
        },
      },
    });
  }

  async remove(id: string) {
    const permission = await this.findOne(id);

    await this.prisma.permission.delete({
      where: { id },
    });

    return { message: 'Permission deleted successfully' };
  }

  async findByCode(code: string) {
    return this.prisma.permission.findUnique({
      where: { code },
      include: {
        roles: {
          include: {
            role: true,
          },
        },
      },
    });
  }
}
