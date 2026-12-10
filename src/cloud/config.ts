// The portal the cloud commands sign in to. Local development for now; set the production address before release.
export const PORTAL_URL = 'http://localhost:5176'

// RESTRIFLOW_SERVER overrides the built-in address, for testing against another portal.
export function portalUrl(env: Record<string, string | undefined> = process.env): string {
  return env.RESTRIFLOW_SERVER ?? PORTAL_URL
}
