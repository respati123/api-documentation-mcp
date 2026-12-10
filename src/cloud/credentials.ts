import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface CloudCredentials {
  server: string
  token: string
  device: string
}

export function credentialsPath(env: Record<string, string | undefined> = process.env): string {
  return join(env.RESTRIFLOW_CONFIG_DIR ?? join(homedir(), '.config', 'restriflow'), 'cloud.json')
}

export function readCredentials(path = credentialsPath()): CloudCredentials | undefined {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<CloudCredentials>
    return typeof value.server === 'string' && typeof value.token === 'string' ? { server: value.server, token: value.token, device: String(value.device ?? '') } : undefined
  } catch {
    return undefined
  }
}

// The token is a session, so the file is private to the user.
export function writeCredentials(credentials: CloudCredentials, path = credentialsPath()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, JSON.stringify(credentials), { mode: 0o600 })
  chmodSync(path, 0o600)
}
