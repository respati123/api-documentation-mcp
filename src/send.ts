import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { SyncRequest, StoredWorkspace, WorkspaceVariable } from './types.js'
import { isSensitiveName, maskSecret, redactBody, sanitizeUrl } from './redact.js'
import { dataDirectory } from './store.js'
import {
  collectResponseReferences,
  containsReference,
  isReference,
  isResponseReference,
  type ReferenceTrigger,
  type RequestReferenceInfo,
  resolveRequestReference,
  resolveResponseReference,
  responseNeedsSend,
  type SavedResponseSnapshot,
  variableNamesIn,
} from './response-references.js'
import { readSavedResponse, saveResponse } from './saved-responses.js'
import { findNode, findParentId, isFolder } from './tree.js'

const timeoutMs = 30_000
const maxBodyChars = 1_000_000
const variablePattern = /\{\{\s*([^{}]+?)\s*\}\}/g
const referencePattern = /\{\{\s*((?:response|request)\.[^{}]+?)\s*\}\}/g
// A request may send at most this many referenced requests before it, so a long chain of references cannot run away.
const maxReferenceDepth = 3

// Non-secret values from globals, then the chosen environment overrides them. Secret values live in the app's encrypted store, so they never resolve here.
function resolveVariables(workspace: StoredWorkspace, environmentId: string | null): { values: Map<string, string>; blocked: Set<string> } {
  const variables = workspace.variables ?? { globals: [], environments: [] }
  const environment = variables.environments.find((item) => item.id === (environmentId ?? workspace.activeEnvironmentId ?? ''))
  const rows: WorkspaceVariable[] = [...variables.globals, ...(environment?.variables ?? [])]
  const values = new Map<string, string>()
  const blocked = new Set<string>()
  for (const row of rows) {
    if (row.secret || row.value === '') {
      blocked.add(row.name)
      values.delete(row.name)
    } else {
      values.set(row.name, row.value)
      blocked.delete(row.name)
    }
  }
  return { values, blocked }
}

// The texts a send reads references from: the request itself, and the values of the variables it uses that hold references.
function referenceTexts(request: SyncRequest, values: Map<string, string>): string[] {
  const text = JSON.stringify(request)
  const usedValues = variableNamesIn(text).flatMap((name) => {
    const value = values.get(name)
    return value !== undefined && containsReference(value) ? [value] : []
  })
  return [text, ...usedValues]
}

// Loads the saved responses of the active environment that the texts' references use. Only those are read.
async function loadReferencedResponses(
  workspaceId: string,
  environmentId: string | null,
  texts: string[],
): Promise<Map<string, SavedResponseSnapshot>> {
  const savedResponses = new Map<string, SavedResponseSnapshot>()
  for (const { requestId } of collectResponseReferences(texts)) {
    if (savedResponses.has(requestId)) continue
    const saved = await readSavedResponse(dataDirectory(), workspaceId, requestId, environmentId)
    if (saved) savedResponses.set(requestId, saved)
  }
  return savedResponses
}

// Sends the requests that references ask to send first (trigger noHistory or expired). A failure stops the send that needs them.
async function sendReferencedRequests(
  texts: string[],
  workspace: StoredWorkspace,
  environmentId: string | null,
  chain: string[],
): Promise<void> {
  const saved = await loadReferencedResponses(workspace.id, environmentId, texts)
  const now = new Date()
  const needed = new Set(
    collectResponseReferences(texts)
      .filter((reference) => responseNeedsSend(saved.get(reference.requestId), reference.trigger, now))
      .map((reference) => reference.requestId),
  )
  for (const requestId of needed) {
    const source = findNode(workspace.tree, requestId)
    if (!source || isFolder(source)) throw new Error(`The request "${requestId}" is no longer in the collection.`)
    if (chain.includes(requestId)) throw new Error(`"${source.name}" refers back to a request that is already being sent.`)
    if (chain.length >= maxReferenceDepth) throw new Error(`References go more than ${maxReferenceDepth} requests deep.`)
    await sendRequest(source, workspace, environmentId, { ancestors: chain })
  }
}

// The folder name of a request, '' at the top level. Request references read it.
function folderName(workspace: StoredWorkspace, requestId: string): string {
  const parentId = findParentId(workspace.tree, requestId)
  if (!parentId) return ''
  return findNode(workspace.tree, parentId)?.name ?? ''
}

function resolveAnyReference(name: string, savedResponses: Map<string, SavedResponseSnapshot>, info: RequestReferenceInfo): string {
  return isResponseReference(name) ? resolveResponseReference(name, savedResponses) : resolveRequestReference(name, info)
}

// shortcut: values under 6 characters are not hidden, since hiding "7" would hide every 7 in the output. Upgrade by hiding by reference, not by value, once the output keeps its structure.
const minHiddenLength = 6

// A value read from a reference is remembered, so the output can hide it even when the server echoes it back.
function remember(value: string, derived: Set<string>): string {
  if (value.length >= minHiddenLength) derived.add(value)
  return value
}

// Replaces every remembered value in a text, longest first, so a value inside a longer one is still hidden.
export function hideDerived(text: string, derived: Set<string>): string {
  let result = text
  for (const value of [...derived].sort((a, b) => b.length - a.length)) result = result.split(value).join('<redacted>')
  return result
}

// A reference is filled from its response or request. A variable whose value is a reference is resolved one level. A reference that cannot be resolved stops the send with its error.
function fill(
  text: string,
  values: Map<string, string>,
  missing: Set<string>,
  savedResponses: Map<string, SavedResponseSnapshot>,
  info: RequestReferenceInfo,
  derived: Set<string>,
): string {
  return text.replace(variablePattern, (match, name: string) => {
    if (isReference(name)) return remember(resolveAnyReference(name, savedResponses, info), derived)
    const value = values.get(name)
    if (value === undefined) {
      missing.add(name)
      return match
    }
    if (!containsReference(value)) return value
    return value.replace(referencePattern, (_inner, reference: string) => remember(resolveAnyReference(reference.trim(), savedResponses, info), derived))
  })
}

const defaultMime: Record<string, string> = {
  json: 'application/json',
  graphql: 'application/json',
  xml: 'application/xml',
  yaml: 'application/yaml',
  edn: 'application/edn',
  text: 'text/plain',
  other: 'text/plain',
}

export type SendOptions = {
  // Return the URL the request would call, without sending it. A dry run never sends the requests that references ask to send first.
  dryRun?: boolean
  // Send only when the URL this request goes to is exactly this one, as shown by a dry run.
  confirmUrl?: string
  // The requests already being sent before this one, when it is sent for a reference.
  ancestors?: string[]
}

export async function sendRequest(request: SyncRequest, workspace: StoredWorkspace, environmentId: string | null, options: SendOptions = {}) {
  const activeEnvironmentId = environmentId ?? workspace.activeEnvironmentId ?? null
  const { values, blocked } = resolveVariables(workspace, activeEnvironmentId)
  const missing = new Set<string>()
  const chain = [...(options.ancestors ?? []), request.id]
  const texts = referenceTexts(request, values)
  if (!options.dryRun) await sendReferencedRequests(texts, workspace, activeEnvironmentId, chain)
  const savedResponses = await loadReferencedResponses(workspace.id, activeEnvironmentId, texts)
  const info: RequestReferenceInfo = {
    name: request.name,
    folder: folderName(workspace, request.id),
    url: request.url,
    query: request.params ?? [],
    headers: request.headers ?? [],
  }
  const derived = new Set<string>()
  const f = (text: string) => fill(text, values, missing, savedResponses, info, derived)
  const headers = new Headers({ Accept: '*/*', 'User-Agent': 'API-Documentation-CLI/0.4.0' })
  for (const header of request.headers ?? []) {
    if (header.enabled && header.name.trim()) headers.set(f(header.name.trim()), f(header.value))
  }

  const url = new URL(f(request.url))
  // A path segment such as :id takes the value of the enabled path parameter with that name. A segment with no value is reported as missing.
  url.pathname = url.pathname
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment
      const name = segment.slice(1)
      const param = (request.pathParams ?? []).find((item) => item.enabled && item.name.trim() === name)
      if (!param) {
        missing.add(name)
        return segment
      }
      return encodeURIComponent(f(param.value))
    })
    .join('/')
  for (const param of request.params ?? []) {
    if (param.enabled && param.name.trim()) url.searchParams.append(f(param.name.trim()), f(param.value))
  }

  const auth = request.auth ?? { type: 'none' as const }
  if (auth.type === 'bearer') headers.set('Authorization', `Bearer ${f(auth.token)}`)
  if (auth.type === 'basic') headers.set('Authorization', `Basic ${Buffer.from(`${f(auth.username)}:${f(auth.password)}`).toString('base64')}`)
  if (auth.type === 'api-key') {
    if (auth.location === 'query') url.searchParams.set(f(auth.name), f(auth.value))
    else headers.set(f(auth.name), f(auth.value))
  }

  let body: string | Blob | FormData | undefined
  const mode = request.bodyMode ?? 'none'
  if (mode === 'urlencoded') {
    const form = new URLSearchParams()
    for (const field of request.bodyFields ?? []) if (field.enabled && field.type === 'text') form.append(f(field.name), f(field.value))
    body = form.toString()
    headers.set('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8')
  } else if (mode === 'form-data') {
    const form = new FormData()
    for (const field of request.bodyFields ?? []) {
      if (!field.enabled) continue
      if (field.type === 'text') form.append(f(field.name), f(field.value))
      else if (field.filePath) form.append(f(field.name), new Blob([await readFile(field.filePath)]), field.fileName || basename(field.filePath))
    }
    // fetch sets the multipart Content-Type with its boundary, so no header is set here.
    body = form
  } else if (mode === 'file') {
    if (!request.bodyPath) throw new Error('This request has no file to send as its body.')
    body = new Blob([await readFile(request.bodyPath)])
    if (!headers.has('Content-Type')) headers.set('Content-Type', request.bodyMimeType || 'application/octet-stream')
  } else if (mode !== 'none' && request.body) {
    body = f(request.body)
    if (!headers.has('Content-Type')) headers.set('Content-Type', request.bodyMimeType || defaultMime[mode] || 'text/plain')
  }

  // Only names this request actually uses are checked. A secret that the request does not reference is not a blocker.
  if (missing.size) {
    const names = [...missing]
    const secretNames = names.filter((name) => blocked.has(name))
    const hint = secretNames.length ? ` Enter the secret values (${secretNames.join(', ')}) in the desktop app.` : ''
    throw new Error(`Variables need a value before sending: ${names.join(', ')}.${hint} Set other values with variable.set.`)
  }

  const method = request.method.toUpperCase()
  const target = sanitizeUrl(url.toString())
  if (options.dryRun) return { dryRun: true as const, method, url: hideDerived(target, derived) }
  if (options.confirmUrl !== undefined && options.confirmUrl !== target) {
    throw new Error(`The target changed. This request now goes to ${target}. Confirm that URL with a dry run before sending.`)
  }
  const started = Date.now()
  const response = await fetch(url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  const responseHeaders = Object.fromEntries(response.headers.entries())
  // A 200 response is kept for later references. Saving is best effort: it never fails the send.
  await saveResponse(dataDirectory(), {
    workspaceId: workspace.id,
    requestId: request.id,
    environmentId: activeEnvironmentId,
    status: response.status,
    statusText: response.statusText,
    url: url.toString(),
    headers: responseHeaders,
    body: text,
  }).catch(() => false)
  // What goes back to the client is redacted: a token in a header or a JSON body is hidden, and so is any value a reference read.
  const shown = (value: string) => hideDerived(value, derived)
  return {
    status: response.status,
    statusText: response.statusText,
    url: shown(sanitizeUrl(response.url || url.toString())),
    durationMs: Date.now() - started,
    headers: Object.fromEntries(Object.entries(responseHeaders).map(([name, value]) => [name, shown(isSensitiveName(name) ? maskSecret(value) : sanitizeUrl(value))])),
    body: shown(redactBody(text.length > maxBodyChars ? text.slice(0, maxBodyChars) : text)),
    bodyTruncated: text.length > maxBodyChars,
  }
}
