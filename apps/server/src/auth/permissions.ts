import { SetMetadata } from '@nestjs/common'
import type { Role } from '@nexora/db'

/**
 * Role-based access control. Routes declare the permission they need; roles are sets of
 * permissions. v1 has one role, OWNER, with every permission (decision D1). Staff roles later are
 * a new Role value plus a line in ROLE_PERMISSIONS — no route changes.
 */
export const PERMISSIONS = [
  'business:read',
  'business:manage',
  'integrations:manage',
  'orders:manage',
  'automations:manage',
  'support:manage',
  'ads:manage',
  'notifications:manage',
  'security:manage',
  'system:read'
] as const
export type Permission = (typeof PERMISSIONS)[number]

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  OWNER: PERMISSIONS
}

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false
}

export const PUBLIC_META = 'nexora:public'
export const PERMISSION_META = 'nexora:permission'

/** Reachable without signing in (setup, sign-in, status, password reset). */
export const Public = () => SetMetadata(PUBLIC_META, true)

/**
 * Permission a route needs. Reads default to "business:read"; every write must name one — the
 * guard refuses writes without it (fail closed).
 */
export const Requires = (permission: Permission) => SetMetadata(PERMISSION_META, permission)
