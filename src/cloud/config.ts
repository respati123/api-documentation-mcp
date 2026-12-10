// Set by the build from PORTAL_URL in .env. Unbundled runs (tests) have no value and use local development.
declare const __PORTAL_URL__: string | undefined

const localPortal = 'http://localhost:5176'
const builtPortal = typeof __PORTAL_URL__ === 'string' && __PORTAL_URL__ !== '' ? __PORTAL_URL__ : undefined

// RESTRIFLOW_SERVER overrides the built-in address, for testing against another portal.
export function portalUrl(env: Record<string, string | undefined> = process.env): string {
  return env.RESTRIFLOW_SERVER ?? builtPortal ?? localPortal
}
