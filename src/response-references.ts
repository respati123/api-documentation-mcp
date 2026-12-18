// A reference reads a value from another request or from a saved response, written inside {{ }}. The desktop app writes the same text:
//   response.<requestId>.body.<JSONPath>   a value from the JSON body of the last saved 2xx response
//   response.<requestId>.raw               the whole body as text
//   response.<requestId>.header.<name>     one header of that response, ignoring case
//   response.<requestId>.url               the URL that response was sent to
//   request.name | request.folder | request.url   of the request being sent
//   request.query.<name> | request.header.<name> one query parameter or header of that request
// A response reference can end with an option: |trigger=never (default), |trigger=noHistory, or |trigger=expired,maxAge=<seconds>.
// The JSONPath supports only dot names and numeric indexes, such as $.data.items[0].id.

// The parts of a saved response that a reference needs.
export type SavedResponseSnapshot = {
  savedAt: string
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  body: string
  truncated: boolean
}

export type ReferenceTrigger = { kind: 'never' } | { kind: 'noHistory' } | { kind: 'expired'; maxAgeSeconds: number }

// The request being sent, as the request.* references read it. Values are the stored ones, before variables are filled.
export type RequestReferenceInfo = {
  name: string
  folder: string
  url: string
  query: Array<{ name: string; value: string; enabled: boolean }>
  headers: Array<{ name: string; value: string; enabled: boolean }>
}

export const responsePrefix = 'response.'
const requestPrefix = 'request.'
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/
const maxTriggerSeconds = 86_400

// The prefixes are checked on the raw text, so a variable name that is not a reference never fails here.
export function isResponseReference(name: string): boolean {
  return name.trim().startsWith(responsePrefix)
}

export function isRequestReference(name: string): boolean {
  return name.trim().startsWith(requestPrefix)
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
    else if (key === 'maxAge' && /^\d+$/.test(value ?? '') && Number(value) >= 1 && Number(value) <= maxTriggerSeconds) maxAgeSeconds = Number(value)
    else throw new Error(`The option "${option.trim()}" in "{{${name}}}" is not supported. Use trigger and maxAge.`)
  }
  if (trigger.kind === 'expired') {
    if (maxAgeSeconds === undefined) throw new Error(`"{{${name}}}" needs maxAge=<seconds> with trigger=expired.`)
    trigger = { kind: 'expired', maxAgeSeconds }
  }
  return { name, trigger }
}

export function resolveResponseReference(text: string, savedResponses: Map<string, SavedResponseSnapshot>): string {
  const name = splitReference(text).name
  const rest = name.slice(responsePrefix.length)
  const dot = rest.indexOf('.')
  const requestId = dot === -1 ? rest : rest.slice(0, dot)
  if (!requestIdPattern.test(requestId)) throw new Error(`"${requestId}" is not a valid request id in the reference "{{${name}}}".`)
  if (dot === -1) throw new Error(`The reference "{{${name}}}" needs an attribute: body, raw, header, or url.`)

  const afterId = rest.slice(dot + 1)
  const attributeEnd = afterId.indexOf('.')
  const attribute = attributeEnd === -1 ? afterId : afterId.slice(0, attributeEnd)
  const path = attributeEnd === -1 ? '' : afterId.slice(attributeEnd + 1)

  const saved = savedResponses.get(requestId)
  if (!saved) throw new Error(`Request "${requestId}" has no saved response yet. Send it first.`)

  if (attribute === 'url') {
    if (path) throw new Error(`The url reference does not take a path: "{{${name}}}".`)
    return saved.url
  }

  if (attribute === 'header') {
    if (!path) throw new Error(`The header reference of "${requestId}" needs a header name.`)
    const wanted = path.toLowerCase()
    const key = Object.keys(saved.headers).find((header) => header.toLowerCase() === wanted)
    if (key === undefined) throw new Error(`Header "${path}" is not in the saved response of "${requestId}".`)
    return saved.headers[key]
  }

  if (attribute === 'raw') {
    if (path) throw new Error(`The raw reference does not take a path: "{{${name}}}".`)
    requireFullBody(saved, requestId)
    return saved.body
  }

  if (attribute === 'body') {
    if (!path) throw new Error(`The body reference of "${requestId}" needs a path, such as body.$.id.`)
    requireFullBody(saved, requestId)
    return selectJsonValue(saved.body, parseJsonPath(path), path, requestId)
  }

  throw new Error(`Unknown response attribute "${attribute}" in "{{${name}}}". Use body, raw, header, or url.`)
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
    if (!key) throw new Error(`The reference "{{${name}}}" needs a ${attribute} name.`)
    const rows = attribute === 'query' ? info.query : info.headers
    const row = rows.find((item) => item.enabled && (attribute === 'query' ? item.name === key : item.name.toLowerCase() === key.toLowerCase()))
    if (!row) throw new Error(`The ${attribute} "${key}" is not set on this request.`)
    value = row.value
  } else {
    throw new Error(`Unknown request attribute "${attribute}" in "{{${name}}}". Use name, folder, url, query, or header.`)
  }

  if (/\{\{/.test(value)) throw new Error(`"{{${name}}}" reads a value that uses a variable. Reference the variable instead.`)
  return value
}

function requireFullBody(saved: SavedResponseSnapshot, requestId: string): void {
  if (saved.truncated) throw new Error(`The saved response of "${requestId}" is larger than 1 MB, so its body cannot be used.`)
}

type PathStep = { key: string } | { index: number }

// Refuses any path it does not understand, so an unsupported path never picks a wrong value.
export function parseJsonPath(path: string): PathStep[] {
  if (!path.startsWith('$')) throw new Error(`The path "${path}" must start with $.`)
  const steps: PathStep[] = []
  let position = 1
  while (position < path.length) {
    const char = path[position]
    if (char === '.') {
      const end = nextBoundary(path, position + 1)
      const key = path.slice(position + 1, end)
      if (!key) throw new Error(`The path "${path}" is not supported. Use dot names and [index] only.`)
      steps.push({ key })
      position = end
    } else if (char === '[') {
      const close = path.indexOf(']', position)
      const inner = close === -1 ? '' : path.slice(position + 1, close)
      if (!/^\d+$/.test(inner)) throw new Error(`The path "${path}" is not supported. Use dot names and [index] only.`)
      steps.push({ index: Number(inner) })
      position = close + 1
    } else {
      throw new Error(`The path "${path}" is not supported. Use dot names and [index] only.`)
    }
  }
  return steps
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
    throw new Error(`The saved body of "${requestId}" is not JSON, so the path "${path}" cannot be read.`)
  }
  for (const step of steps) {
    if ('key' in step) {
      if (!isPlainObject(value) || !Object.hasOwn(value, step.key)) throw notFound(path, requestId)
      value = value[step.key]
    } else {
      if (!Array.isArray(value) || step.index >= value.length) throw notFound(path, requestId)
      value = value[step.index]
    }
  }
  return toText(value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function notFound(path: string, requestId: string): Error {
  return new Error(`Path ${path} was not found in the saved response of "${requestId}".`)
}

function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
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

// The request ids a text refers to, in order of first use. Used to load only the saved responses a request needs.
export function referencedRequestIds(text: string): string[] {
  const ids: string[] = []
  for (const { requestId } of collectResponseReferences([text])) if (!ids.includes(requestId)) ids.push(requestId)
  return ids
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

const responseAttributes = ['body', 'raw', 'header', 'url']
const requestAttributes = ['name', 'folder', 'url', 'query', 'header']

// Checks the syntax of one reference without reading any saved response, so a wrong attribute, option, or path is refused when it is written.
export function checkReference(text: string): void {
  const { name } = splitReference(text)
  const [, second = '', ...rest] = name.split('.')
  if (isResponseReference(name)) {
    if (!requestIdPattern.test(second)) throw new Error(`"${second}" is not a valid request id in the reference "{{${name}}}".`)
    const attribute = rest[0] ?? ''
    if (!responseAttributes.includes(attribute)) throw new Error(`Unknown response attribute "${attribute}" in "{{${name}}}". Use body, raw, header, or url.`)
    const path = rest.slice(1).join('.')
    if (attribute === 'body') parseJsonPath(path)
    else if (attribute === 'header' && !path) throw new Error(`The header reference "{{${name}}}" needs a header name.`)
    else if ((attribute === 'raw' || attribute === 'url') && path) throw new Error(`The ${attribute} reference "{{${name}}}" does not take a path.`)
    return
  }
  if (!requestAttributes.includes(second)) throw new Error(`Unknown request attribute "${second}" in "{{${name}}}". Use name, folder, url, query, or header.`)
  if ((second === 'query' || second === 'header') && rest.length === 0) throw new Error(`The reference "{{${name}}}" needs a ${second} name.`)
}

// The problems in the references of a text. Nothing is resolved, so this runs before any saved response exists.
export function referenceProblems(text: string): string[] {
  const problems: string[] = []
  for (const match of text.matchAll(/\{\{\s*((?:response|request)\.[^{}]+?)\s*\}\}/g)) {
    try {
      checkReference(match[1].trim())
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error))
    }
  }
  return problems
}

// Throws with the first problem, so a write that holds a wrong reference is refused.
export function assertReferences(text: string): void {
  const [problem] = referenceProblems(text)
  if (problem) throw new Error(problem)
}

