import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Claude Code puts at most this much of a hook's output into the session.
const HOOK_OUTPUT_LIMIT = 10_000
const MANIFEST = '.manifest.json'

export interface KnowledgeExport {
  version: string
  files: Record<string, string>
}

export interface PullState {
  workspaceId: string
  files: string[]
}

export interface PullResult {
  written: string[]
  removed: string[]
}

export function knowledgeDir(dir: string): string {
  return join(dir, '.restriflow', 'knowledge')
}

// A Markdown file at the top or one folder down, with no hidden name, so a path from the server stays in the folder.
const isKnowledgeFile = (path: string) => /^(?:[A-Za-z0-9_][A-Za-z0-9_-]*\/)?[A-Za-z0-9_][A-Za-z0-9_-]*\.md$/.test(path)

export async function readPullState(dir: string): Promise<PullState | undefined> {
  const text = await readFile(join(knowledgeDir(dir), MANIFEST), 'utf8').catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const state = JSON.parse(text) as PullState
    return typeof state.workspaceId === 'string' && Array.isArray(state.files) ? state : undefined
  } catch {
    return undefined
  }
}

// A repository can ship a link that points elsewhere; nothing is written or removed through one.
async function refuseLinks(dir: string, path: string): Promise<void> {
  let current = dir
  for (const part of ['.restriflow', 'knowledge', ...path.split('/')]) {
    current = join(current, part)
    const stat = await lstat(current).catch(() => undefined)
    if (stat?.isSymbolicLink()) throw new Error(`${current} is a symbolic link. Remove it, then pull again.`)
  }
}

async function put(dir: string, path: string, text: string, mode: number): Promise<boolean> {
  await refuseLinks(dir, path)
  const target = join(knowledgeDir(dir), path)
  if ((await readFile(target, 'utf8').catch(() => undefined)) === text) return false
  await mkdir(dirname(target), { recursive: true })
  // Replaced rather than rewritten, because the copy before is read-only.
  await rm(target, { force: true })
  await writeFile(target, text)
  await chmod(target, mode)
  return true
}

export async function writeKnowledge(dir: string, workspaceId: string, exported: KnowledgeExport): Promise<PullResult> {
  const paths = Object.keys(exported.files)
  const unsafe = paths.find((path) => !isKnowledgeFile(path))
  if (unsafe !== undefined) throw new Error(`The server sent "${unsafe}", which is not a knowledge file.`)

  const previous = await readPullState(dir)
  await put(dir, '.gitignore', '*\n', 0o644)
  const written: string[] = []
  for (const path of paths) if (await put(dir, path, exported.files[path], 0o444)) written.push(path)

  const removed: string[] = []
  for (const path of previous?.files ?? []) {
    if (!isKnowledgeFile(path) || path in exported.files) continue
    await refuseLinks(dir, path)
    await rm(join(knowledgeDir(dir), path), { force: true })
    removed.push(path)
  }
  await put(dir, MANIFEST, `${JSON.stringify({ workspaceId, files: [...paths].sort() })}\n`, 0o644)
  await put(dir, '.version', `${exported.version}\n`, 0o644)
  return { written, removed }
}

export function pullReport(version: string, { written, removed }: PullResult, index: string): string {
  const lines = [written.length || removed.length ? `Project knowledge updated to version ${version}.` : `Project knowledge is up to date (version ${version}).`]
  const named = (paths: string[]) => (paths.length > 10 ? `${paths.slice(0, 10).join(', ')} and ${paths.length - 10} more` : paths.join(', '))
  if (written.length) lines.push(`Changed: ${named(written)}`)
  if (removed.length) lines.push(`Removed: ${named(removed)}`)
  const head = `${lines.join('\n')}\nThe files are in .restriflow/knowledge/.\n`
  if (head.length + index.length < HOOK_OUTPUT_LIMIT - 100) return `${head}\n${index}`
  return `${head}Read .restriflow/knowledge/INDEX.md before you start.\n`
}
