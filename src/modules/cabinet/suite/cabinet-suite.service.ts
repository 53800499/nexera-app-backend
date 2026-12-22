import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { CabinetAuteurMessage, Prisma, TenantType } from '@prisma/client';

@Injectable()
export class CabinetSuiteService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly jwtService?: JwtService,
  ) {}

  private async getOrCreateCabinetEntite(cabinetTenantId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: cabinetTenantId },
    });
    if (!tenant) throw new NotFoundException('Cabinet introuvable.');
    let entite = await this.prisma.cabinetEntite.findUnique({
      where: { tenantId: cabinetTenantId },
    });
    if (!entite) {
      entite = await this.prisma.cabinetEntite.create({
        data: {
          tenantId: cabinetTenantId,
          raisonSociale: tenant.name || 'Cabinet d’Expertise Comptable',
        },
      });
    }
    return { tenant, entite };
  }

  // =========================================================================
  // 1. MON CABINET — GESTION INTERNE (COMPTA / PAIE / FISCALITÉ DU CABINET)
  // =========================================================================

  async enterOwnCabinetWorkspace(
    cabinetTenantId: string,
    actor: { sub?: string; id?: string; email?: string },
  ) {
    if (!this.jwtService) {
      throw new BadRequestException('Service JWT indisponible.');
    }
    const { tenant } = await this.getOrCreateCabinetEntite(cabinetTenantId);

    const permissions = [
      'dashboard.read',
      'manage:clients',
      'manage:invoices',
      'manage:payments',
      'manage:compta',
      'fiscalite.read',
      'fiscalite.write',
      'fiscalite.tva.manage',
      'fiscalite.is.manage',
      'fiscalite.liasse.manage',
      'fiscalite.fec.export',
      'manage:rh',
      'ndf.read',
      'reports.read',
      'settings.read',
      'manage:settings',
    ];

    const payload = {
      sub: actor.sub || actor.id || cabinetTenantId,
      email: actor.email || 'cabinet@nexera.app',
      tenantId: cabinetTenantId,
      tenantType: 'company',
      roles: ['CABINET_INTERNAL_ADMIN'],
      permissions,
      actingAsCabinetTenantId: cabinetTenantId,
      actingCompanyName: `${tenant.name} (Gestion interne Cabinet)`,
      actingCabinetRoleCode: 'ASSOCIE',
      actingCabinetRoleLabel: 'Gestion Interne du Cabinet',
      actingCabinetNiveau: 'SIGNATURE',
      actingCollaborateurNom: actor.email || 'Associé Cabinet',
    };

    const accessToken = this.jwtService.sign(payload, { expiresIn: '2h' });
    const expiresAt = Date.now() + 2 * 60 * 60 * 1000;

    return {
      accessToken,
      expiresAt,
      company: { id: tenant.id, name: `${tenant.name} (Gestion interne)` },
      actingAsCabinetTenantId: cabinetTenantId,
      actingCabinetRoleCode: 'ASSOCIE',
      actingCabinetRoleLabel: 'Gestion Interne du Cabinet',
      actingCabinetNiveau: 'SIGNATURE',
      actingCollaborateurNom: actor.email || 'Associé Cabinet',
      permissions,
      roles: ['CABINET_INTERNAL_ADMIN'],
    };
  }

  // =========================================================================
  // 2. CONFIG e-MECeF CABINET & BALANCE ÂGÉE / RELANCES HONORAIRES
  // =========================================================================

  async getEmecefConfig(cabinetTenantId: string) {
    const cfg = await (this.prisma as any).cabinetEmecefConfig.findUnique({
      where: { cabinetTenantId },
    });
    return (
      cfg || {
        cabinetTenantId,
        nim: '',
        ifuCabinet: '',
        apiToken: '',
        mode: 'SANDBOX',
        tauxHoraireDefaut: 25000,
        coutHoraireDefaut: 10000,
      }
    );
  }

  async upsertEmecefConfig(
    cabinetTenantId: string,
    body: {
      nim?: string;
      ifuCabinet?: string;
      apiToken?: string;
      mode?: string;
      tauxHoraireDefaut?: number;
      coutHoraireDefaut?: number;
    },
  ) {
    return (this.prisma as any).cabinetEmecefConfig.upsert({
      where: { cabinetTenantId },
      update: {
        ...(body.nim !== undefined ? { nim: body.nim?.trim() || null } : {}),
        ...(body.ifuCabinet !== undefined ? { ifuCabinet: body.ifuCabinet?.trim() || null } : {}),
        ...(body.apiToken !== undefined ? { apiToken: body.apiToken?.trim() || null } : {}),
        ...(body.mode ? { mode: body.mode } : {}),
        ...(body.tauxHoraireDefaut !== undefined
          ? { tauxHoraireDefaut: Math.max(0, Number(body.tauxHoraireDefaut) || 0) }
          : {}),
        ...(body.coutHoraireDefaut !== undefined
          ? { coutHoraireDefaut: Math.max(0, Number(body.coutHoraireDefaut) || 0) }
          : {}),
      },
      create: {
        cabinetTenantId,
        nim: body.nim?.trim() || null,
        ifuCabinet: body.ifuCabinet?.trim() || null,
        apiToken: body.apiToken?.trim() || null,
        mode: body.mode || 'SANDBOX',
        tauxHoraireDefaut: Math.max(0, Number(body.tauxHoraireDefaut ?? 25000)),
        coutHoraireDefaut: Math.max(0, Number(body.coutHoraireDefaut ?? 10000)),
      },
    });
  }

  async getHonorairesBalanceAgee(cabinetTenantId: string) {
    const { entite } = await this.getOrCreateCabinetEntite(cabinetTenantId);
    const notes = await this.prisma.cabinetNoteHonoraires.findMany({
      where: {
        isDeleted: false,
        mandat: { cabinetEntiteId: entite.id },
        statut: { in: ['EMISE', 'EN_RETARD'] },
      },
      include: { mandat: true },
      orderBy: { dateEmission: 'asc' },
    });

    const now = Date.now();
    const buckets = { j0_30: 0, j31_60: 0, plus60: 0, totalImpaye: 0, nbImpayees: notes.length };
    const items = notes.map((n) => {
      const ageDays = Math.max(0, Math.floor((now - new Date(n.dateEmission).getTime()) / 86400000));
      const amt = Math.round(Number(n.montantTotalTtc || 0));
      buckets.totalImpaye += amt;
      if (ageDays <= 30) buckets.j0_30 += amt;
      else if (ageDays <= 60) buckets.j31_60 += amt;
      else buckets.plus60 += amt;
      return {
        id: n.id,
        numero: n.numero,
        mandatId: n.cabinetClientMandatId,
        clientTenantId: n.mandat.clientTenantId,
        dateEmission: n.dateEmission,
        montantTotalTtc: amt,
        statut: n.statut,
        ageDays,
      };
    });

    return { buckets, items };
  }

  async relancerHonorairesEchus(cabinetTenantId: string) {
    const { entite } = await this.getOrCreateCabinetEntite(cabinetTenantId);
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);

    const overdue = await this.prisma.cabinetNoteHonoraires.findMany({
      where: {
        isDeleted: false,
        mandat: { cabinetEntiteId: entite.id },
        statut: { in: ['EMISE', 'EN_RETARD'] },
        dateEmission: { lte: cutoff },
      },
      include: { mandat: true },
    });

    if (overdue.length === 0) {
      return {
        success: true,
        relancees: 0,
        message: 'Aucune note d’honoraires échue (> 30 jours) à relancer.',
      };
    }

    await this.prisma.cabinetNoteHonoraires.updateMany({
      where: { id: { in: overdue.map((n) => n.id) } },
      data: { statut: 'EN_RETARD' },
    });

    for (const n of overdue) {
      await this.prisma.cabinetMessage
        .create({
          data: {
            cabinetClientMandatId: n.cabinetClientMandatId,
            auteurId: entite.id,
            auteurType: CabinetAuteurMessage.COLLABORATEUR_CABINET,
            contenu: `Relance d'honoraires — La note n° ${n.numero} d'un montant de ${Math.round(n.montantTotalTtc).toLocaleString('fr-FR')} ${n.deviseCode} (émise le ${new Date(n.dateEmission).toLocaleDateString('fr-FR')}) reste en attente de règlement.`,
          },
        })
        .catch(() => {});
    }

    return {
      success: true,
      relancees: overdue.length,
      message: `${overdue.length} note(s) d'honoraires échue(s) passée(s) en retard et relancée(s) dans le fil client.`,
    };
  }

  // =========================================================================
  // 3. GROUPES DE SOCIÉTÉS (HOLDING / FILIALES) & CONSOLIDATION MULTI-SOCIÉTÉS
  // =========================================================================

  async listGroupes(cabinetTenantId: string) {
    const groupes = await (this.prisma as any).cabinetGroupeSocietes.findMany({
      where: { cabinetTenantId },
      include: { membres: true },
      orderBy: { createdAt: 'desc' },
    });
    const tenantIds = new Set<string>();
    for (const g of groupes) {
      if (g.holdingTenantId) tenantIds.add(g.holdingTenantId);
      for (const m of g.membres || []) tenantIds.add(m.companyTenantId);
    }
    const tenants = tenantIds.size
      ? await this.prisma.tenant.findMany({
          where: { id: { in: Array.from(tenantIds) } },
          select: { id: true, name: true },
        })
      : [];
    const nameMap = new Map(tenants.map((t) => [t.id, t.name]));

    return groupes.map((g: any) => ({
      ...g,
      holdingName: g.holdingTenantId ? nameMap.get(g.holdingTenantId) || null : null,
      membres: (g.membres || []).map((m: any) => ({
        ...m,
        companyName: nameMap.get(m.companyTenantId) || m.companyTenantId.slice(0, 8),
      })),
    }));
  }

  async createGroupe(
    cabinetTenantId: string,
    body: { nom: string; code: string; holdingTenantId?: string; description?: string },
  ) {
    const code = String(body.code || '').trim().toUpperCase();
    const nom = String(body.nom || '').trim();
    if (!code || !nom) {
      throw new BadRequestException('Le code et le nom du groupe sont requis.');
    }
    const exists = await (this.prisma as any).cabinetGroupeSocietes.findUnique({
      where: { cabinetTenantId_code: { cabinetTenantId, code } },
    });
    if (exists) {
      throw new ConflictException(`Le groupe ${code} existe déjà.`);
    }
    const groupe = await (this.prisma as any).cabinetGroupeSocietes.create({
      data: {
        cabinetTenantId,
        code,
        nom,
        holdingTenantId: body.holdingTenantId || null,
        description: body.description?.trim() || null,
      },
      include: { membres: true },
    });
    if (body.holdingTenantId) {
      await (this.prisma as any).cabinetGroupeMembre
        .create({
          data: {
            groupeId: groupe.id,
            companyTenantId: body.holdingTenantId,
            roleGroupe: 'HOLDING',
            tauxDetention: 100,
            methodeConsolidation: 'INTEGRATION_GLOBALE',
          },
        })
        .catch(() => {});
    }
    return groupe;
  }

  async addGroupeMembre(
    cabinetTenantId: string,
    groupeId: string,
    body: {
      companyTenantId: string;
      roleGroupe?: string;
      tauxDetention?: number;
      methodeConsolidation?: string;
    },
  ) {
    const groupe = await (this.prisma as any).cabinetGroupeSocietes.findFirst({
      where: { id: groupeId, cabinetTenantId },
    });
    if (!groupe) throw new NotFoundException('Groupe introuvable.');

    return (this.prisma as any).cabinetGroupeMembre.upsert({
      where: {
        groupeId_companyTenantId: {
          groupeId,
          companyTenantId: body.companyTenantId,
        },
      },
      update: {
        roleGroupe: body.roleGroupe || 'FILIALE',
        tauxDetention: Math.min(100, Math.max(0, Number(body.tauxDetention ?? 100))),
        methodeConsolidation: body.methodeConsolidation || 'INTEGRATION_GLOBALE',
      },
      create: {
        groupeId,
        companyTenantId: body.companyTenantId,
        roleGroupe: body.roleGroupe || 'FILIALE',
        tauxDetention: Math.min(100, Math.max(0, Number(body.tauxDetention ?? 100))),
        methodeConsolidation: body.methodeConsolidation || 'INTEGRATION_GLOBALE',
      },
    });
  }

  async getGroupeConsolidation(cabinetTenantId: string, groupeId: string) {
    const groupe = await (this.prisma as any).cabinetGroupeSocietes.findFirst({
      where: { id: groupeId, cabinetTenantId },
      include: { membres: true },
    });
    if (!groupe) throw new NotFoundException('Groupe introuvable.');

    const membres = groupe.membres || [];
    const tenantIds: string[] = membres.map((m: any) => m.companyTenantId);

    const [tenants, aggRows] = tenantIds.length
      ? await Promise.all([
          this.prisma.tenant.findMany({
            where: { id: { in: tenantIds } },
            select: { id: true, name: true },
          }),
          (this.prisma as any)
            .$queryRaw`
              SELECT e.tenant_id AS "tenantId",
                     COALESCE(SUM(CASE WHEN c.numero_compte LIKE '7%' THEN (l.montant_credit - l.montant_debit) ELSE 0 END), 0) AS "produits",
                     COALESCE(SUM(CASE WHEN c.numero_compte LIKE '6%' THEN (l.montant_debit - l.montant_credit) ELSE 0 END), 0) AS "charges",
                     COALESCE(SUM(CASE WHEN c.numero_compte LIKE '5%' THEN (l.montant_debit - l.montant_credit) ELSE 0 END), 0) AS "tresorerie",
                     COALESCE(SUM(CASE WHEN c.numero_compte LIKE '10%' OR c.numero_compte LIKE '11%' OR c.numero_compte LIKE '12%' THEN (l.montant_credit - l.montant_debit) ELSE 0 END), 0) AS "capitauxPropres",
                     COALESCE(SUM(CASE WHEN c.numero_compte LIKE '451%' OR c.numero_compte LIKE '181%' OR c.numero_compte LIKE '458%' THEN ABS(l.montant_debit - l.montant_credit) ELSE 0 END), 0) AS "intragroupe"
              FROM compta_ecriture_ligne l
              INNER JOIN compta_ecriture e ON e.id = l.ecriture_id
              INNER JOIN compta_compte c ON c.id = l.compte_id
              WHERE e.tenant_id IN (${Prisma.join(tenantIds)})
                AND e.statut = 'VALIDEE'
                AND c.tenant_id = e.tenant_id
              GROUP BY e.tenant_id
            `
            .catch(() => []),
        ])
      : [[], []];

    const nameMap = new Map<string, string>(tenants.map((t: any) => [t.id, t.name]));
    const aggMap = new Map<
      string,
      { produits: number; charges: number; tresorerie: number; capitauxPropres: number; intragroupe: number }
    >(
      (aggRows || []).map((r: any) => [
        String(r.tenantId),
        {
          produits: Number(r.produits || 0),
          charges: Number(r.charges || 0),
          tresorerie: Number(r.tresorerie || 0),
          capitauxPropres: Number(r.capitauxPropres || 0),
          intragroupe: Number(r.intragroupe || 0),
        },
      ]),
    );

    const entities = membres.map((m: any) => {
      const agg = aggMap.get(m.companyTenantId) || {
        produits: 0,
        charges: 0,
        tresorerie: 0,
        capitauxPropres: 0,
        intragroupe: 0,
      };
      const ratio =
        m.methodeConsolidation === 'INTEGRATION_PROPORTIONNELLE'
          ? Number(m.tauxDetention || 100) / 100
          : 1;

      return {
        companyTenantId: m.companyTenantId,
        companyName: nameMap.get(m.companyTenantId) || m.companyTenantId.slice(0, 8),
        roleGroupe: m.roleGroupe,
        tauxDetention: Number(m.tauxDetention || 100),
        produits: Math.round(agg.produits * ratio),
        charges: Math.round(agg.charges * ratio),
        resultat: Math.round((agg.produits - agg.charges) * ratio),
        tresorerie: Math.round(agg.tresorerie * ratio),
        capitauxPropres: Math.round(agg.capitauxPropres * ratio),
        intragroupe451_181: Math.round(agg.intragroupe),
      };
    });

    const totaux = entities.reduce(
      (acc, e) => ({
        produits: acc.produits + e.produits,
        charges: acc.charges + e.charges,
        resultat: acc.resultat + e.resultat,
        tresorerie: acc.tresorerie + e.tresorerie,
        capitauxPropres: acc.capitauxPropres + e.capitauxPropres,
        intragroupeAElider: acc.intragroupeAElider + e.intragroupe451_181,
      }),
      {
        produits: 0,
        charges: 0,
        resultat: 0,
        tresorerie: 0,
        capitauxPropres: 0,
        intragroupeAElider: 0,
      },
    );

    return { groupe: { id: groupe.id, code: groupe.code, nom: groupe.nom }, entities, totaux };
  }

  // =========================================================================
  // 4. DOSSIER PERMANENT & ANNOTATIONS SUR FEUILLES MAÎTRESSES
  // =========================================================================

  async listDossierPermanent(cabinetTenantId: string, companyTenantId?: string) {
    return (this.prisma as any).cabinetDossierPermanentDoc.findMany({
      where: {
        cabinetTenantId,
        ...(companyTenantId ? { companyTenantId } : {}),
      },
      orderBy: [{ rubrique: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async createDossierPermanentDoc(
    cabinetTenantId: string,
    userId: string | null,
    body: {
      companyTenantId: string;
      rubrique: string;
      titre: string;
      reference?: string;
      dateDocument?: string;
      dateExpiration?: string;
      fichierUrl?: string;
      notes?: string;
    },
  ) {
    if (!body.companyTenantId || !body.rubrique || !body.titre?.trim()) {
      throw new BadRequestException('Dossier client, rubrique et titre sont requis.');
    }
    return (this.prisma as any).cabinetDossierPermanentDoc.create({
      data: {
        cabinetTenantId,
        companyTenantId: body.companyTenantId,
        rubrique: body.rubrique,
        titre: body.titre.trim(),
        reference: body.reference?.trim() || null,
        dateDocument: body.dateDocument ? new Date(body.dateDocument) : null,
        dateExpiration: body.dateExpiration ? new Date(body.dateExpiration) : null,
        fichierUrl: body.fichierUrl || null,
        notes: body.notes?.trim() || null,
        createdBy: userId,
      },
    });
  }

  async deleteDossierPermanentDoc(cabinetTenantId: string, id: string) {
    const doc = await (this.prisma as any).cabinetDossierPermanentDoc.findFirst({
      where: { id, cabinetTenantId },
    });
    if (!doc) throw new NotFoundException('Document introuvable.');
    await (this.prisma as any).cabinetDossierPermanentDoc.delete({ where: { id } });
    return { success: true };
  }

  async listRevisionNotes(
    cabinetTenantId: string,
    companyTenantId: string,
    exerciceCode?: string,
  ) {
    return (this.prisma as any).cabinetRevisionCycleNote.findMany({
      where: {
        cabinetTenantId,
        companyTenantId,
        ...(exerciceCode ? { exerciceCode } : {}),
      },
      orderBy: { cycleCode: 'asc' },
    });
  }

  async upsertRevisionNote(
    cabinetTenantId: string,
    actorLabel: string,
    body: {
      companyTenantId: string;
      exerciceCode: string;
      cycleCode: string;
      statutRevision?: string;
      commentaire?: string;
      conclusion?: string;
    },
  ) {
    const statut = body.statutRevision || 'REVISE_JUNIOR';
    const isValidation = statut === 'VALIDE_SENIOR' || statut === 'VISE_ASSOCIE';

    return (this.prisma as any).cabinetRevisionCycleNote.upsert({
      where: {
        cabinetTenantId_companyTenantId_exerciceCode_cycleCode: {
          cabinetTenantId,
          companyTenantId: body.companyTenantId,
          exerciceCode: body.exerciceCode,
          cycleCode: body.cycleCode,
        },
      },
      update: {
        statutRevision: statut,
        ...(body.commentaire !== undefined ? { commentaire: body.commentaire } : {}),
        ...(body.conclusion !== undefined ? { conclusion: body.conclusion } : {}),
        revisePar: isValidation ? undefined : actorLabel,
        validePar: isValidation ? actorLabel : undefined,
      },
      create: {
        cabinetTenantId,
        companyTenantId: body.companyTenantId,
        exerciceCode: body.exerciceCode,
        cycleCode: body.cycleCode,
        statutRevision: statut,
        commentaire: body.commentaire || null,
        conclusion: body.conclusion || null,
        revisePar: actorLabel,
        validePar: isValidation ? actorLabel : null,
      },
    });
  }

  // =========================================================================
  // 5. RENTABILITÉ PAR DOSSIER & COLLABORATEUR
  // =========================================================================

  async getRentabilite(cabinetTenantId: string) {
    const { entite } = await this.getOrCreateCabinetEntite(cabinetTenantId);
    const cfg = await this.getEmecefConfig(cabinetTenantId);
    const coutHoraire = Number(cfg.coutHoraireDefaut || 10000);
    const tauxHoraire = Number(cfg.tauxHoraireDefaut || 25000);

    const [mandats, temps, notes] = await Promise.all([
      this.prisma.cabinetClientMandat.findMany({
        where: { cabinetEntiteId: entite.id, isDeleted: false },
      }),
      this.prisma.cabinetTempsPasse.findMany({
        where: { isDeleted: false, mission: { mandat: { cabinetEntiteId: entite.id } } },
        include: {
          collaborateur: { select: { id: true, nomPrenoms: true } },
          mission: { select: { cabinetClientMandatId: true } },
        },
      }),
      this.prisma.cabinetNoteHonoraires.findMany({
        where: { isDeleted: false, statut: { not: 'ANNULEE' }, mandat: { cabinetEntiteId: entite.id } },
      }),
    ]);

    const tenantIds = mandats.map((m) => m.clientTenantId);
    const tenants = tenantIds.length
      ? await this.prisma.tenant.findMany({
          where: { id: { in: tenantIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameMap = new Map(tenants.map((t) => [t.id, t.name]));

    const parDossier = mandats.map((m) => {
      const mTemps = temps.filter((t) => t.mission.cabinetClientMandatId === m.id);
      const heuresTotales = Math.round(mTemps.reduce((s, t) => s + Number(t.dureeHeures || 0), 0) * 10) / 10;
      const heuresFacturables =
        Math.round(mTemps.filter((t) => t.facturable).reduce((s, t) => s + Number(t.dureeHeures || 0), 0) * 10) / 10;
      const coutInterne = Math.round(heuresTotales * coutHoraire);
      const valorisationTheorique = Math.round(heuresFacturables * tauxHoraire);
      const honorairesFacturesHt = Math.round(
        notes
          .filter((n) => n.cabinetClientMandatId === m.id)
          .reduce((s, n) => s + Number(n.montantTotalHt || 0), 0),
      );
      const margeNette = honorairesFacturesHt - coutInterne;
      const tauxMarge =
        honorairesFacturesHt > 0 ? Math.round((margeNette / honorairesFacturesHt) * 100) : null;

      return {
        mandatId: m.id,
        companyTenantId: m.clientTenantId,
        companyName: nameMap.get(m.clientTenantId) || m.clientTenantId.slice(0, 8),
        heuresTotales,
        heuresFacturables,
        coutInterne,
        valorisationTheorique,
        honorairesFacturesHt,
        margeNette,
        tauxMarge,
      };
    });

    const collabMap = new Map<
      string,
      { collaborateurId: string; nom: string; heuresTotales: number; heuresFacturables: number }
    >();
    for (const t of temps) {
      const cid = t.collaborateurId;
      const cur = collabMap.get(cid) || {
        collaborateurId: cid,
        nom: t.collaborateur?.nomPrenoms || 'Collaborateur',
        heuresTotales: 0,
        heuresFacturables: 0,
      };
      cur.heuresTotales += Number(t.dureeHeures || 0);
      if (t.facturable) cur.heuresFacturables += Number(t.dureeHeures || 0);
      collabMap.set(cid, cur);
    }

    const parCollaborateur = Array.from(collabMap.values()).map((c) => ({
      ...c,
      heuresTotales: Math.round(c.heuresTotales * 10) / 10,
      heuresFacturables: Math.round(c.heuresFacturables * 10) / 10,
      tauxFacturation:
        c.heuresTotales > 0 ? Math.round((c.heuresFacturables / c.heuresTotales) * 100) : 0,
      valeurProduite: Math.round(c.heuresFacturables * tauxHoraire),
    }));

    return {
      parametres: { coutHoraire, tauxHoraire },
      parDossier,
      parCollaborateur,
    };
  }

  // =========================================================================
  // 6. SECRÉTARIAT JURIDIQUE ANNUEL (AGO & AFFECTATION RÉSULTAT)
  // =========================================================================

  async listAssemblees(cabinetTenantId: string, companyTenantId?: string) {
    return (this.prisma as any).cabinetAssembleeJuridique.findMany({
      where: {
        cabinetTenantId,
        ...(companyTenantId ? { companyTenantId } : {}),
      },
      orderBy: [{ exerciceAnnee: 'desc' }, { dateLimiteAgo: 'asc' }],
    });
  }

  async createAssemblee(
    cabinetTenantId: string,
    body: {
      companyTenantId: string;
      exerciceAnnee: number;
      typeAssemblee?: string;
      dateCloture?: string;
      resultatNet?: number;
      reserveLegale?: number;
      dividendes?: number;
      reportANouveau?: number;
      presidentSeance?: string;
      associesPresents?: string;
      resolutionsNotes?: string;
    },
  ) {
    const annee = Number(body.exerciceAnnee) || new Date().getFullYear() - 1;
    const dateCloture = body.dateCloture ? new Date(body.dateCloture) : new Date(`${annee}-12-31`);
    const dateLimiteAgo = new Date(dateCloture);
    dateLimiteAgo.setMonth(dateLimiteAgo.getMonth() + 6);

    return (this.prisma as any).cabinetAssembleeJuridique.create({
      data: {
        cabinetTenantId,
        companyTenantId: body.companyTenantId,
        exerciceAnnee: annee,
        typeAssemblee: body.typeAssemblee || 'AGO_APPROBATION',
        dateCloture,
        dateLimiteAgo,
        resultatNet: Number(body.resultatNet || 0),
        reserveLegale: Number(body.reserveLegale || 0),
        dividendes: Number(body.dividendes || 0),
        reportANouveau: Number(body.reportANouveau || 0),
        statut: 'A_PREPARER',
        presidentSeance: body.presidentSeance?.trim() || null,
        associesPresents: body.associesPresents?.trim() || null,
        resolutionsNotes: body.resolutionsNotes?.trim() || null,
      },
    });
  }

  async updateAssemblee(
    cabinetTenantId: string,
    id: string,
    body: { statut?: string; dateTenue?: string; resolutionsNotes?: string },
  ) {
    const existing = await (this.prisma as any).cabinetAssembleeJuridique.findFirst({
      where: { id, cabinetTenantId },
    });
    if (!existing) throw new NotFoundException('Assemblée introuvable.');
    return (this.prisma as any).cabinetAssembleeJuridique.update({
      where: { id },
      data: {
        ...(body.statut ? { statut: body.statut } : {}),
        ...(body.dateTenue ? { dateTenue: new Date(body.dateTenue) } : {}),
        ...(body.resolutionsNotes !== undefined ? { resolutionsNotes: body.resolutionsNotes } : {}),
      },
    });
  }

  // =========================================================================
  // 7. REPRISE DE DOSSIER (IMPORT BALANCE N-1 EN 1 CLIC)
  // =========================================================================

  async importBalanceReprise(
    cabinetTenantId: string,
    companyTenantId: string,
    userId: string | null,
    body: {
      dateReprise?: string;
      libelle?: string;
      lignes: Array<{ numeroCompte: string; libelle: string; debit: number; credit: number }>;
    },
  ) {
    const link = await this.prisma.cabinetCompanyAccess.findUnique({
      where: {
        cabinetTenantId_companyTenantId: { cabinetTenantId, companyTenantId },
      },
    });
    if (!link) throw new NotFoundException('Accès au dossier client non autorisé.');

    const lignes = (body.lignes || []).filter(
      (l) => l.numeroCompte?.trim() && (Number(l.debit) > 0 || Number(l.credit) > 0),
    );
    if (lignes.length < 2) {
      throw new BadRequestException('Importez au moins 2 lignes de balance équilibrées.');
    }

    const totalD = lignes.reduce((s, l) => s + (Number(l.debit) || 0), 0);
    const totalC = lignes.reduce((s, l) => s + (Number(l.credit) || 0), 0);
    if (Math.abs(totalD - totalC) > 1) {
      throw new BadRequestException(
        `Balance déséquilibrée : Total Débit (${Math.round(totalD)}) ≠ Total Crédit (${Math.round(totalC)}).`,
      );
    }

    const exercice = await (this.prisma as any).comptaExercice.findFirst({
      where: { tenantId: companyTenantId, statut: 'OUVERT' },
      include: { periodes: { orderBy: { anneeMois: 'asc' } } },
    });
    if (!exercice || !exercice.periodes?.length) {
      throw new BadRequestException('Aucun exercice comptable ouvert sur ce dossier client.');
    }

    const journal =
      (await (this.prisma as any).comptaJournal.findFirst({
        where: { tenantId: companyTenantId, codeJournal: { in: ['AN', 'RAN', 'OD'] } },
      })) ||
      (await (this.prisma as any).comptaJournal.findFirst({
        where: { tenantId: companyTenantId },
      }));
    if (!journal) {
      throw new BadRequestException('Aucun journal comptable disponible sur ce dossier.');
    }

    const ecritureLignes: any[] = [];
    let comptesCrees = 0;

    for (let i = 0; i < lignes.length; i++) {
      const l = lignes[i];
      const num = l.numeroCompte.trim().toUpperCase();
      let compte = await (this.prisma as any).comptaCompte.findFirst({
        where: { tenantId: companyTenantId, numeroCompte: num },
      });
      if (!compte) {
        const cls = parseInt(num.charAt(0), 10);
        compte = await (this.prisma as any).comptaCompte.create({
          data: {
            tenantId: companyTenantId,
            numeroCompte: num,
            libelle: (l.libelle || `Compte ${num}`).trim(),
            classe: Number.isNaN(cls) ? 4 : cls,
            statut: 'ACTIF',
            sensAttendu: [1, 7].includes(cls) ? 'CREDITEUR' : 'DEBITEUR',
          },
        });
        comptesCrees++;
      }
      ecritureLignes.push({
        ordre: i + 1,
        compteId: compte.id,
        libelleLigne: l.libelle || `Reprise ${num}`,
        montantDebit: Math.round(Number(l.debit) || 0),
        montantCredit: Math.round(Number(l.credit) || 0),
      });
    }

    const dateEcriture = body.dateReprise ? new Date(body.dateReprise) : new Date(exercice.dateDebut);
    const ecriture = await (this.prisma as any).comptaEcriture.create({
      data: {
        tenantId: companyTenantId,
        exerciceId: exercice.id,
        periodeId: exercice.periodes[0].id,
        journalId: journal.id,
        dateEcriture,
        datePiece: dateEcriture,
        refPiece: `REPRISE-${new Date().getFullYear()}`,
        libelle: body.libelle?.trim() || 'REPORT — Reprise balance d’ouverture (Import Cabinet)',
        statut: 'EN_ATTENTE_VALIDATION',
        origine: 'MANUELLE',
        saisiPar: userId || cabinetTenantId,
        creePar: userId || cabinetTenantId,
        lignes: { create: ecritureLignes },
      },
    });

    return {
      success: true,
      ecritureId: ecriture.id,
      lignesImportees: ecritureLignes.length,
      comptesCrees,
      message: `Balance importée (${ecritureLignes.length} lignes, ${comptesCrees} compte(s) créé(s)). Écriture transmise en file de validation.`,
    };
  }

  // =========================================================================
  // 8. ONBOARDING AUTOMATIQUE VIA LIEN D'INVITATION CABINET
  // =========================================================================

  async getPublicInvitation(token: string) {
    const inv = await (this.prisma as any).cabinetClientInvitation.findUnique({
      where: { token },
    });
    if (!inv || inv.statut !== 'EN_ATTENTE' || new Date(inv.expiresAt) < new Date()) {
      throw new NotFoundException('Invitation introuvable ou expirée.');
    }
    const cabinet = await this.prisma.tenant.findUnique({
      where: { id: inv.cabinetTenantId },
      select: { name: true },
    });
    return {
      companyName: inv.companyName,
      contactName: inv.contactName,
      contactEmail: inv.contactEmail,
      ifu: inv.ifu,
      cabinetName: cabinet?.name || 'Cabinet d’Expertise Comptable',
      expiresAt: inv.expiresAt,
    };
  }

  async acceptInvitation(companyTenantId: string, token: string) {
    const inv = await (this.prisma as any).cabinetClientInvitation.findUnique({
      where: { token },
    });
    if (!inv || inv.statut !== 'EN_ATTENTE' || new Date(inv.expiresAt) < new Date()) {
      throw new BadRequestException('Invitation invalide ou expirée.');
    }

    const perms =
      Array.isArray(inv.permissions) && inv.permissions.length > 0
        ? inv.permissions
        : ['ACCOUNTING_READ', 'TAX_READ', 'INVOICES_READ', 'PAYMENTS_READ', 'CLIENTS_READ'];

    await this.prisma.cabinetCompanyAccess.upsert({
      where: {
        cabinetTenantId_companyTenantId: {
          cabinetTenantId: inv.cabinetTenantId,
          companyTenantId,
        },
      },
      update: { permissions: perms },
      create: {
        cabinetTenantId: inv.cabinetTenantId,
        companyTenantId,
        permissions: perms,
      },
    });

    const { entite } = await this.getOrCreateCabinetEntite(inv.cabinetTenantId);
    await this.prisma.cabinetClientMandat
      .create({
        data: {
          cabinetEntiteId: entite.id,
          clientTenantId: companyTenantId,
          typeMandat: 'TENUE_COMPTABLE',
          dateDebut: new Date(),
        },
      })
      .catch(() => {});

    await (this.prisma as any).cabinetClientInvitation.update({
      where: { id: inv.id },
      data: { statut: 'ACCEPTEE' },
    });

    return {
      success: true,
      message: 'Votre entreprise a été automatiquement rattachée à votre cabinet comptable.',
    };
  }
}
