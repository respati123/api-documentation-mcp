import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { type KitLayout, layoutRoot } from './entries.js'

// Written beside the installed kit. It lists every file the install wrote, so an update removes only those.
export interface KitManifest {
  workspaceId: string
  layout: KitLayout
  roles: string[]
  // The version of each installed role, as the workspace published it.
  versions: Record<string, number>
  files: string[]
  installedAt: string
}

export function manifestPath(dir: string, layout: KitLayout): string {
  return join(dir, layoutRoot(layout), 'restriflow-kit.json')
}

export async function readManifest(path: string): Promise<KitManifest | undefined> {
  const text = await readFile(path, 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  const parsed = JSON.parse(text) as Omit<KitManifest, 'versions'> & { versions?: Record<string, number> }
  // A manifest from before versions were recorded has none.
  return { ...parsed, versions: parsed.versions ?? {} }
}

export async function writeManifest(path: string, manifest: KitManifest): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`)
}

// Files the last install wrote that the new kit no longer has.
export function staleFiles(previous: string[], current: Record<string, string>): string[] {
  return previous.filter((path) => !(path in current))
}
