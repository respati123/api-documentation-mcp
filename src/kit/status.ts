export interface RoleStatus {
  role: string
  installed: number | null
  latest: number
  updateAvailable: boolean
}

// One line per role: the version this project has, the latest the workspace publishes, and whether an update is due.
export function statusLines(roles: RoleStatus[]): string[] {
  return roles.map((role) => `${role.role}: installed ${role.installed ?? 'none'}, latest ${role.latest}${role.updateAvailable ? ' (update available)' : ''}`)
}
