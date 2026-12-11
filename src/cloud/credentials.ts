import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { portalUrl } from './config.js'

export interface CloudCredentials {
  server: string
  token: string
}

export interface KeychainEntry {
  getPassword(): string | null
  setPassword(token: string): void
  deleteCredential(): boolean
}

export type Keychain = (server: string) => KeychainEntry

// The desktop app reads and writes the same entry (src/main/cloud-session.ts there), so one sign-in serves both.
export async function osKeychain(): Promise<Keychain> {
  const { Entry } = await import('@napi-rs/keyring')
  return (server) => {
    try {
      // Linux is pinned to Secret Service: the fallback, the kernel keyring, is emptied by a reboot.
      return new Entry('restriflow', server, { linux: { store: 'secret-service' } })
    } catch (error) {
      throw new Error(`No OS keychain is available, so the sign-in cannot be stored safely (${error instanceof Error ? error.message : error}). On Linux, install and unlock GNOME Keyring or KWallet.`)
    }
  }
}

export function legacyCredentialsPath(env: Record<string, string | undefined> = process.env): string {
  return join(env.RESTRIFLOW_CONFIG_DIR ?? join(homedir(), '.config', 'restriflow'), 'cloud.json')
}

// Versions up to 0.10 kept the token in a plain file. It moves to the keychain on first use, and the file goes.
function moveLegacyToken(entry: KeychainEntry, server: string, path: string): string | null {
  let saved: Partial<CloudCredentials>
  try {
    saved = JSON.parse(readFileSync(path, 'utf8')) as Partial<CloudCredentials>
  } catch {
    return null
  }
  if (saved.server !== server) return null
  const token = typeof saved.token === 'string' && saved.token !== '' ? saved.token : null
  if (token) entry.setPassword(token)
  rmSync(path, { force: true })
  return token
}

export const cloudServer = (): string => new URL(portalUrl()).origin

export function readCredentials(keychain: Keychain, server = cloudServer(), legacyPath = legacyCredentialsPath()): CloudCredentials | undefined {
  const entry = keychain(server)
  const stored = entry.getPassword()
  // A plain file left beside a keychain sign-in is stale, and still holds a token.
  const token = stored ?? moveLegacyToken(entry, server, legacyPath)
  if (stored) dropLegacyFile(server, legacyPath)
  return token ? { server, token } : undefined
}

function dropLegacyFile(server: string, path: string): void {
  try {
    if ((JSON.parse(readFileSync(path, 'utf8')) as Partial<CloudCredentials>).server === server) rmSync(path, { force: true })
  } catch {
    // No file, or not ours to remove.
  }
}

export function writeCredentials(keychain: Keychain, credentials: CloudCredentials, legacyPath = legacyCredentialsPath()): void {
  keychain(credentials.server).setPassword(credentials.token)
  dropLegacyFile(credentials.server, legacyPath)
}

// Ends the session on the server and forgets it here. The desktop app shares it, so it is signed out too.
export async function signOut(keychain: Keychain, server = cloudServer(), legacyPath = legacyCredentialsPath()): Promise<{ revoked: boolean }> {
  const credentials = readCredentials(keychain, server, legacyPath)
  if (!credentials) return { revoked: true }
  const revoked = await fetch(new URL('/api/auth/logout', server), { method: 'POST', headers: { authorization: `Bearer ${credentials.token}` } }).then(
    (response) => response.ok,
    () => false,
  )
  keychain(server).deleteCredential()
  return { revoked }
}
