// Bundles the CLI and MCP server for Node 22. The portal address comes from PORTAL_URL in .env (or the environment) and is
// written into the bundle, so a published build knows where to sign in without a flag.
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'

function portalFromEnvFile() {
  if (!existsSync('.env')) return undefined
  const line = readFileSync('.env', 'utf8').split('\n').find((text) => text.startsWith('PORTAL_URL='))
  return line?.slice('PORTAL_URL='.length).trim() || undefined
}

const portal = process.env.PORTAL_URL || portalFromEnvFile()
if (!portal && process.env.CI) {
  console.error('PORTAL_URL is not set. A CI build must not fall back to local development.')
  process.exit(1)
}
if (!portal) {
  console.warn('PORTAL_URL is not set in .env: the build falls back to http://localhost:5176 for local development.')
}

await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // A native addon: npm installs the binary for the user's platform, so it stays outside the bundle.
  external: ['@napi-rs/keyring'],
  outfile: 'dist/index.js',
  // Some bundled CommonJS dependencies (inquirer's mute-stream) call require(); this gives the ESM bundle a require.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
  define: { __PORTAL_URL__: JSON.stringify(portal ?? '') },
  logLevel: 'warning',
})
chmodSync('dist/index.js', 0o755)
console.log(`built dist/index.js with portal ${portal ?? 'localhost (fallback)'}`)
