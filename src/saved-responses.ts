import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { SavedResponseSnapshot } from './response-references.js'

// The same files the desktop app writes: responses/<workspaceId>/<requestId>.<environmentId or no-env>.json.
// Every 2xx response is kept, one per request and environment. These files hold response bodies and headers, which can contain tokens.
// They are never returned whole, and they are never synced.
export const savedResponseMinStatus = 200
export const savedResponseMaxStatus = 299
export const noEnvironment = 'no-env'
export const maxSavedBodyBytes = 1024 * 1024

const idPattern = /^[A-Za-z0-9_-]{1,128}$/
const fileNamePattern = /^([A-Za-z0-9_-]{1,128})\.([A-Za-z0-9_-]{1,128})\.json$/

const savedResponseSchema = z.object({
  savedAt: z.string(),
  status: z.number().int().min(savedResponseMinStatus).max(savedResponseMaxStatus),
  statusText: z.string(),
  url: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  truncated: z.boolean(),
})

export type SavedResponseSummary = { requestId: string; savedAt: string; status: number; statusText: string; truncated: boolean }

function assertSafeId(kind: 'workspace' | 'request' | 'environment', id: string): void {
  if (!idPattern.test(id)) throw new Error(`The ${kind} id cannot be used to save a response.`)
}

function environmentPart(environmentId: string | null): string {
  if (environmentId === null) return noEnvironment
  assertSafeId('environment', environmentId)
  return environmentId
}

export function responseFilePath(dataDir: string, workspaceId: string, requestId: string, environmentId: string | null): string {
  assertSafeId('workspace', workspaceId)
  assertSafeId('request', requestId)
  return join(dataDir, 'responses', workspaceId, `${requestId}.${environmentPart(environmentId)}.json`)
}

export type SaveResponseInput = {
  workspaceId: string
  requestId: string
  environmentId: string | null
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  body: string
}

// Writes a temporary file and renames it, so a reader never sees a half-written file.
// Returns false, and writes nothing, when the status is not 2xx.
export async function saveResponse(dataDir: string, input: SaveResponseInput, now: Date = new Date()): Promise<boolean> {
  if (input.status < savedResponseMinStatus || input.status > savedResponseMaxStatus) return false
  const file = responseFilePath(dataDir, input.workspaceId, input.requestId, input.environmentId)
  const bytes = Buffer.from(input.body, 'utf8')
  const truncated = bytes.byteLength > maxSavedBodyBytes
  const saved = {
    savedAt: now.toISOString(),
    status: input.status,
    statusText: input.statusText,
    url: input.url,
    headers: input.headers,
    body: truncated ? bytes.subarray(0, maxSavedBodyBytes).toString('utf8') : input.body,
    truncated,
  }
  await mkdir(join(dataDir, 'responses', input.workspaceId), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(saved), { flag: 'wx' })
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
  return true
}

// Undefined when the request has never been saved in this environment. Throws when the file exists but is not valid.
export async function readSavedResponse(
  dataDir: string,
  workspaceId: string,
  requestId: string,
  environmentId: string | null,
): Promise<SavedResponseSnapshot | undefined> {
  const file = responseFilePath(dataDir, workspaceId, requestId, environmentId)
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`The saved response for "${requestId}" is not valid JSON.`)
  }
  const parsed = savedResponseSchema.safeParse(json)
  if (!parsed.success) throw new Error(`The saved response for "${requestId}" has an unexpected format.`)
  return parsed.data
}

async function readDirectory(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}

// Lists the saved responses of one workspace in one environment without their bodies. A file that cannot be read is skipped.
export async function listSavedResponses(
  dataDir: string,
  workspaceId: string,
  environmentId: string | null,
): Promise<SavedResponseSummary[]> {
  assertSafeId('workspace', workspaceId)
  const part = environmentPart(environmentId)
  const names = await readDirectory(join(dataDir, 'responses', workspaceId))
  const requestIds = names.flatMap((name) => {
    const match = fileNamePattern.exec(name)
    return match && match[2] === part ? [match[1]] : []
  })
  const summaries = await Promise.all(
    requestIds.map(async (requestId): Promise<SavedResponseSummary | undefined> => {
      try {
        const saved = await readSavedResponse(dataDir, workspaceId, requestId, environmentId)
        if (!saved) return undefined
        return { requestId, savedAt: saved.savedAt, status: saved.status, statusText: saved.statusText, truncated: saved.truncated }
      } catch {
        return undefined
      }
    }),
  )
  return summaries
    .filter((summary): summary is SavedResponseSummary => summary !== undefined)
    .sort((left, right) => left.requestId.localeCompare(right.requestId))
}

// Deletes the saved response of one request in one environment. Returns false when there was none.
export async function deleteSavedResponse(dataDir: string, workspaceId: string, requestId: string, environmentId: string | null): Promise<boolean> {
  try {
    await rm(responseFilePath(dataDir, workspaceId, requestId, environmentId))
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
}

// Deletes saved files of requests or environments the workspace no longer has, and files in the old one-file-per-request format.
export async function pruneSavedResponses(
  dataDir: string,
  workspaceId: string,
  liveRequestIds: ReadonlySet<string>,
  liveEnvironmentIds: ReadonlySet<string>,
): Promise<void> {
  assertSafeId('workspace', workspaceId)
  const directory = join(dataDir, 'responses', workspaceId)
  const names = await readDirectory(directory)
  await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .filter((name) => {
        const match = fileNamePattern.exec(name)
        if (!match) return true
        const [, requestId, part] = match
        const environmentLive = part === noEnvironment || liveEnvironmentIds.has(part)
        return !liveRequestIds.has(requestId) || !environmentLive
      })
      .map((name) => rm(join(directory, name), { force: true })),
  )
}

// Deletes every saved response of a workspace. Called when the workspace is deleted.
export async function removeSavedResponses(dataDir: string, workspaceId: string): Promise<void> {
  assertSafeId('workspace', workspaceId)
  await rm(join(dataDir, 'responses', workspaceId), { recursive: true, force: true })
}

// The request and environment ids a workspace still has, read from its stored JSON.
export function liveSavedResponseIds(workspace: { tree: unknown[]; variables?: { environments: Array<{ id: string }> } }): {
  requestIds: Set<string>
  environmentIds: Set<string>
} {
  const requestIds = new Set<string>()
  const visit = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      const item = node as { kind?: unknown; id?: unknown; children?: unknown }
      if (item.kind === 'request' && typeof item.id === 'string') requestIds.add(item.id)
      if (Array.isArray(item.children)) visit(item.children)
    }
  }
  visit(workspace.tree)
  return { requestIds, environmentIds: new Set((workspace.variables?.environments ?? []).map((environment) => environment.id)) }
}
