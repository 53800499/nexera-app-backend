export interface JwtPayload {
  sub: string;
  tenantId: string;
  tenantType: string;

  email: string;

  roles: string[];
  permissions: string[];
  isSuperAdmin?: boolean;
  isAssistanceSession?: boolean;
  ticketRef?: string;
  justification?: string;
  actingAsCabinetTenantId?: string;
  actingCompanyName?: string;
  actingCabinetRoleCode?: string;
  actingCabinetRoleLabel?: string;
  actingCabinetNiveau?: string;
  actingCollaborateurNom?: string;
}
