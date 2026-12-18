import { isRecord } from '../shared/utils/record.js'

// A reference reads a value from another request or from a saved response, written inside {{ }}:
//   response.<requestId>.body.<JSONPath>   a value from the JSON body of the last saved 2xx response
//   response.<requestId>.raw               the whole body as text
//   response.<requestId>.header.<name>     one header of that response, ignoring case
//   response.<requestId>.url               the URL that response was sent to
//   request.name | request.folder | request.url   of the request being sent
//   request.query.<name> | request.header.<name> one query parameter or header of that request
// A response reference can end with an option: |trigger=never (default), |trigger=noHistory, or |trigger=expired,maxAge=<seconds>.
// The JSONPath supports only dot names and numeric indexes, such as $.data.items[0].id.

// Only the fields the reference needs. The main process holds the full saved file.
export type SavedResponseSnapshot = {
  savedAt: string
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  body: string
  truncated: boolean
}

// The saved responses of the workspace in the active environment, keyed by request id.
export type SavedResponses = Map<string, SavedResponseSnapshot>

export type ReferenceTrigger = { kind: 'never' } | { kind: 'noHistory' } | { kind: 'expired'; maxAgeSeconds: number }

export type ReferenceErrorCode =
  | 'missing-response'
  | 'missing-request'
  | 'missing-path'
  | 'cycle'
  | 'too-deep'
  | 'source-failed'
  | 'invalid'

// A reference that cannot be resolved. The code tells the UI what to offer, such as opening the request to send first.
export class ResponseReferenceError extends Error {
  readonly code: ReferenceErrorCode
  readonly requestId: string | undefined

  constructor(code: ReferenceErrorCode, message: string, requestId?: string) {
    super(message)
    this.name = 'ResponseReferenceError'
    this.code = code
    this.requestId = requestId
  }
}

const responsePrefix = 'response.'
const requestPrefix = 'request.'
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/
const maxTriggerSeconds = 86_400

// The prefix is checked on the raw text, so a variable name that is not a reference never throws here.
export function isResponseReference(name: string): boolean {
  return name.trim().startsWith(responsePrefix)
}

export function isRequestReference(name: string): boolean {
  return name.trim().startsWith(requestPrefix)
}

// The short text a saved-response reference shows in a field, such as "Login › data.token". The request name comes from the caller, which
// knows the tree; an unknown request keeps its id. Anything that is not a readable response reference is shown as it is.
export function referenceLabel(text: string, requestName: (requestId: string) => string | undefined): string {
  let name: string
  try {
    name = splitReference(text).name
  } catch {
    return text.trim()
  }
  if (!name.startsWith(responsePrefix)) return name
  const rest = name.slice(responsePrefix.length)
  const dot = rest.indexOf('.')
  const requestId = dot === -1 ? rest : rest.slice(0, dot)
  const detail = dot === -1 ? '' : rest.slice(dot + 1)
  const path = detail.startsWith('body.$') ? detail.slice('body.$'.length).replace(/^\./, '') : detail.replace(/^header\./, 'header ')
  return `${requestName(requestId) ?? requestId} › ${path || 'body'}`
}

// Any reference, response or request. These names are reserved, so a variable can never use them.
export function isReference(name: string): boolean {
  return isResponseReference(name) || isRequestReference(name)
}

// True when a value contains a reference, such as a variable whose value is {{response.login.body.$.token}}.
export function containsReference(value: string): boolean {
  return /\{\{\s*(?:response|request)\./.test(value)
}

// Splits "response.login.body.$.id|trigger=expired,maxAge=60" into the name and its trigger.
export function splitReference(text: string): { name: string; trigger: ReferenceTrigger } {
  const bar = text.indexOf('|')
  const name = (bar === -1 ? text : text.slice(0, bar)).trim()
  if (bar === -1) return { name, trigger: { kind: 'never' } }

  let trigger: ReferenceTrigger = { kind: 'never' }
  let maxAgeSeconds: number | undefined
  for (const option of text.slice(bar + 1).split(',')) {
    const [key, value] = option.split('=').map((part) => part.trim())
    if (key === 'trigger' && value === 'never') trigger = { kind: 'never' }
    else if (key === 'trigger' && value === 'noHistory') trigger = { kind: 'noHistory' }
    else if (key === 'trigger' && value === 'expired') trigger = { kind: 'expired', maxAgeSeconds: 0 }
    else if (key === 'maxAge' && /^\d+$/.test(value ?? '') && Number(value) >= 1 && Number(value) <= maxTriggerSeconds)
      maxAgeSeconds = Number(value)
    else
      throw new ResponseReferenceError(
        'invalid',
        `The option "${option.trim()}" in "{{${name}}}" is not supported. Use trigger and maxAge.`,
      )
  }
  if (trigger.kind === 'expired') {
    if (maxAgeSeconds === undefined)
      throw new ResponseReferenceError('invalid', `"{{${name}}}" needs maxAge=<seconds> with trigger=expired.`)
    trigger = { kind: 'expired', maxAgeSeconds }
  }
  return { name, trigger }
}

export function resolveResponseReference(text: string, savedResponses: SavedResponses): string {
  const name = splitReference(text).name
  const rest = name.slice(responsePrefix.length)
  const dot = rest.indexOf('.')
  const requestId = dot === -1 ? rest : rest.slice(0, dot)
  if (!requestIdPattern.test(requestId)) {
    throw new ResponseReferenceError('invalid', `"${requestId}" is not a valid request id in the reference "{{${name}}}".`)
  }
  if (dot === -1)
    throw new ResponseReferenceError('invalid', `The reference "{{${name}}}" needs an attribute: body, raw, header, or url.`, requestId)

  const afterId = rest.slice(dot + 1)
  const attributeEnd = afterId.indexOf('.')
  const attribute = attributeEnd === -1 ? afterId : afterId.slice(0, attributeEnd)
  const path = attributeEnd === -1 ? '' : afterId.slice(attributeEnd + 1)

  const saved = savedResponses.get(requestId)
  if (!saved)
    throw new ResponseReferenceError('missing-response', `Request "${requestId}" has no saved response yet. Send it first.`, requestId)

  if (attribute === 'url') {
    if (path) throw new ResponseReferenceError('invalid', `The url reference does not take a path: "{{${name}}}".`, requestId)
    return saved.url
  }

  if (attribute === 'header') {
    if (!path) throw new ResponseReferenceError('invalid', `The header reference of "${requestId}" needs a header name.`, requestId)
    const wanted = path.toLowerCase()
    const key = Object.keys(saved.headers).find((header) => header.toLowerCase() === wanted)
    if (key === undefined)
      throw new ResponseReferenceError('missing-path', `Header "${path}" is not in the saved response of "${requestId}".`, requestId)
    return saved.headers[key]
  }

  if (attribute === 'raw') {
    if (path) throw new ResponseReferenceError('invalid', `The raw reference does not take a path: "{{${name}}}".`, requestId)
    requireFullBody(saved, requestId)
    return saved.body
  }

  if (attribute === 'body') {
    if (!path)
      throw new ResponseReferenceError('invalid', `The body reference of "${requestId}" needs a path, such as body.$.id.`, requestId)
    requireFullBody(saved, requestId)
    return selectJsonValue(saved.body, parseJsonPath(path), path, requestId)
  }

  throw new ResponseReferenceError(
    'invalid',
    `Unknown response attribute "${attribute}" in "{{${name}}}". Use body, raw, header, or url.`,
    requestId,
  )
}

// The request being sent, as the request.* references read it. Values are the stored ones, before variables are filled.
export type RequestReferenceInfo = {
  name: string
  folder: string
  url: string
  query: Array<{ name: string; value: string; enabled: boolean }>
  headers: Array<{ name: string; value: string; enabled: boolean }>
}

export function resolveRequestReference(text: string, info: RequestReferenceInfo): string {
  const name = splitReference(text).name
  const rest = name.slice(requestPrefix.length)
  const dot = rest.indexOf('.')
  const attribute = dot === -1 ? rest : rest.slice(0, dot)
  const key = dot === -1 ? '' : rest.slice(dot + 1)

  let value: string
  if (attribute === 'name') value = info.name
  else if (attribute === 'folder') value = info.folder
  else if (attribute === 'url') value = info.url
  else if (attribute === 'query' || attribute === 'header') {
    if (!key) throw new ResponseReferenceError('invalid', `The reference "{{${name}}}" needs a ${attribute} name.`)
    const rows = attribute === 'query' ? info.query : info.headers
    const row = rows.find(
      (item) => item.enabled && (attribute === 'query' ? item.name === key : item.name.toLowerCase() === key.toLowerCase()),
    )
    if (!row) throw new ResponseReferenceError('missing-path', `The ${attribute} "${key}" is not set on this request.`)
    value = row.value
  } else {
    throw new ResponseReferenceError(
      'invalid',
      `Unknown request attribute "${attribute}" in "{{${name}}}". Use name, folder, url, query, or header.`,
    )
  }

  if (containsReference(value) || /\{\{/.test(value)) {
    throw new ResponseReferenceError('invalid', `"{{${name}}}" reads a value that uses a variable. Reference the variable instead.`)
  }
  return value
}

function requireFullBody(saved: SavedResponseSnapshot, requestId: string): void {
  if (saved.truncated) {
    throw new ResponseReferenceError(
      'invalid',
      `The saved response of "${requestId}" is larger than 1 MB, so its body cannot be used.`,
      requestId,
    )
  }
}

type PathStep = { key: string } | { index: number }

// Reads a path such as $.data.items[0].id. Anything else is refused, so an unsupported path never silently picks a wrong value.
export function parseJsonPath(path: string): PathStep[] {
  if (!path.startsWith('$')) throw new ResponseReferenceError('invalid', `The path "${path}" must start with $.`)
  const steps: PathStep[] = []
  let position = 1
  while (position < path.length) {
    const char = path[position]
    if (char === '.') {
      const end = nextBoundary(path, position + 1)
      const key = path.slice(position + 1, end)
      if (!key) throw unsupportedPath(path)
      steps.push({ key })
      position = end
    } else if (char === '[') {
      const close = path.indexOf(']', position)
      const inner = close === -1 ? '' : path.slice(position + 1, close)
      if (!/^\d+$/.test(inner)) throw unsupportedPath(path)
      steps.push({ index: Number(inner) })
      position = close + 1
    } else {
      throw unsupportedPath(path)
    }
  }
  return steps
}

function unsupportedPath(path: string): ResponseReferenceError {
  return new ResponseReferenceError('invalid', `The path "${path}" is not supported. Use dot names and [index] only.`)
}

function nextBoundary(path: string, from: number): number {
  for (let index = from; index < path.length; index += 1) {
    if (path[index] === '.' || path[index] === '[') return index
  }
  return path.length
}

function selectJsonValue(body: string, steps: PathStep[], path: string, requestId: string): string {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new ResponseReferenceError(
      'invalid',
      `The saved body of "${requestId}" is not JSON, so the path "${path}" cannot be read.`,
      requestId,
    )
  }
  for (const step of steps) {
    if ('key' in step) {
      if (!isRecord(value) || !Object.hasOwn(value, step.key)) throw notFound(path, requestId)
      value = value[step.key]
    } else {
      if (!Array.isArray(value) || step.index >= value.length) throw notFound(path, requestId)
      value = value[step.index]
    }
  }
  return toText(value)
}

function notFound(path: string, requestId: string): ResponseReferenceError {
  return new ResponseReferenceError('missing-path', `Path ${path} was not found in the saved response of "${requestId}".`, requestId)
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

// The request ids a text refers to, in the order they first appear. Used to load only the saved responses a request needs.
export function referencedRequestIds(text: string): string[] {
  const ids: string[] = []
  for (const { requestId } of collectResponseReferences([text])) if (!ids.includes(requestId)) ids.push(requestId)
  return ids
}

// Every response reference in the texts, with its trigger. The same request can appear more than once, with different triggers.
export function collectResponseReferences(texts: string[]): Array<{ requestId: string; trigger: ReferenceTrigger }> {
  const references: Array<{ requestId: string; trigger: ReferenceTrigger }> = []
  for (const text of texts) {
    for (const match of text.matchAll(/\{\{\s*(response\.[^{}]+?)\s*\}\}/g)) {
      const { name, trigger } = splitReference(match[1])
      const requestId = name.slice(responsePrefix.length).split('.')[0]
      if (requestIdPattern.test(requestId)) references.push({ requestId, trigger })
    }
  }
  return references
}

// The names used inside {{ }} in a text, such as token for {{token}}. Reference names are left out.
export function variableNamesIn(text: string): string[] {
  const names: string[] = []
  for (const match of text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
    const name = match[1].trim()
    if (!isReference(name) && !names.includes(name)) names.push(name)
  }
  return names
}

// Whether a response reference needs its request sent first, given its trigger. A missing response with trigger never is left to the resolver, which blocks the send.
export function responseNeedsSend(saved: SavedResponseSnapshot | undefined, trigger: ReferenceTrigger, now: Date): boolean {
  if (trigger.kind === 'never') return false
  if (!saved) return true
  if (trigger.kind === 'noHistory') return false
  return now.getTime() - Date.parse(saved.savedAt) > trigger.maxAgeSeconds * 1000
}

// Menu entries for the saved responses of a workspace. Each entry is a complete reference that works as it is.
// The value is never shown, because a body can hold a token, so each entry is marked secret.
export function savedResponseSuggestions(
  summaries: SavedResponseSummary[],
  describe: (summary: SavedResponseSummary) => string,
): Array<{ name: string; scope: string; secret: true }> {
  return summaries.flatMap((summary) => {
    const scope = describe(summary)
    return [
      { name: `${responsePrefix}${summary.requestId}.raw`, scope, secret: true as const },
      { name: `${responsePrefix}${summary.requestId}.body.$`, scope, secret: true as const },
    ]
  })
}

export type SavedResponseSummary = {
  requestId: string
  savedAt: string
  status: number
  statusText: string
  truncated: boolean
}
