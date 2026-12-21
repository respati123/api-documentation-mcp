// Which values of an API request are secret, and how they are hidden from an agent or a reader.
// web-new-2/src/features/portal/utils/redaction.ts and mcp/src/redaction.ts are copies of this file: change it here,
// then copy it to both. Their tests fail while a copy differs. It imports nothing, so it runs in all three.

export const redactedMarker = '<redacted>'

const sensitiveName = /authorization|cookie|token|secret|password|api[-_]?key|\bkey\b/i

// ; , & } and quotes also occur inside passwords, so they end an unquoted value only at the end of it
// or in front of the next field.
const stop = String.raw`[;,&}"'\x60](?=$|[\s;,&})\]"'\x60]|[.!?:](?:\s|$)|[\w.%-]+(?:\[\])?\s*[=:])`
const quoted = String.raw`"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'`
// A {{reference}} followed by prose ends the value; one followed by more text is part of a literal.
const reference = String.raw`\{\{[^{}]*\}\}(?=$|\s|[)\]]|[.!?](?:\s|$)|${stop})`
const unquoted = String.raw`(?:\{\{[^{}]*\}\}|(?!${stop})[^\r\n])+`
// A sensitive name, then : or =, then the value.
const assignment = new RegExp(
  String.raw`((?:authorization|cookie|token|secret|password|api[-_]?key|\bkey\b)[\w-]*["']?\s*[:=]\s*(?:(?:Bearer|Basic)[ \t]+)?)(${quoted}|${reference}|${unquoted})`,
  'gi',
)
// Every pair of a Cookie header is secret, not only the one before the first ;
const cookiePairs =
  /(cookie[ \t]*:[ \t]*)([^\s"'`;=]+=(?:"[^"\r\n]*"|[^"'`;\r\n]*)(?:;[ \t]*[^\s"'`;=]+(?:=(?:"[^"\r\n]*"|[^"'`;\r\n]*))?)+)/gi
const userInfo = /(\/\/)([^/?#\s"'@]+)@/g

const textFields = ['url', 'body', 'documentation', 'bodyVariables', 'preScript', 'postScript', 'deprecationReason']
const namedFields = ['headers', 'params', 'pathParams', 'bodyFields']
export const authSecrets: Record<string, string[]> = { bearer: ['token'], basic: ['username', 'password'], 'api-key': ['value'] }
// A JSON schema describes a secret without holding one, except under the keys of schemaValue. Anything with a key that
// is not a schema word is data, and is hidden whole.
const schemaKeys = new Set(
  'type format description title $ref $defs properties additionalProperties items required enum const default example examples nullable readOnly writeOnly deprecated minLength maxLength pattern minimum maximum allOf anyOf oneOf not'.split(
    ' ',
  ),
)
const schemaValue = /^(example|examples|default|const|enum)$/

export function isSensitiveName(name: string): boolean {
  return sensitiveName.test(name)
}

// Not a secret: nothing, a {{reference}}, the scheme of an Authorization header, or the two together.
export function maskValue(value: string, marker = redactedMarker): string {
  return /^\s*(?:(?:Bearer|Basic)(?:\s+|$))?(?:\{\{[^{}]+\}\})?\s*$/.test(value) ? value : marker
}

export function redactText(text: string, marker = redactedMarker): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return redactPlain(text, marker)
  }
  if (typeof parsed !== 'object' || parsed === null) return redactPlain(text, marker)
  const safe = redactJson(parsed, marker)
  if (JSON.stringify(safe) === JSON.stringify(parsed)) return text
  // shortcut: a changed body is written out again, so integers past 2^53 lose precision in what is shown.
  return JSON.stringify(safe, null, text.includes('\n') ? 2 : 0)
}

// A request with every literal secret hidden. Fields that hold no secret are kept.
export function redactRequest<T extends object>(request: T, marker = redactedMarker): T {
  const safe: Record<string, unknown> = { ...(request as Record<string, unknown>) }
  for (const field of textFields) {
    const text = safe[field]
    if (typeof text === 'string') safe[field] = redactText(text, marker)
  }
  for (const field of namedFields) {
    const items = safe[field]
    if (Array.isArray(items)) safe[field] = items.map((item) => redactNamed(item, marker))
  }
  if (isRecord(safe.auth)) safe.auth = redactAuth(safe.auth, marker)
  if (Array.isArray(safe.responses)) safe.responses = safe.responses.map((response) => redactResponse(response, marker))
  if (isRecord(safe.openApiSchemas)) safe.openApiSchemas = redactJson(safe.openApiSchemas, marker)
  return safe as T
}

function redactPlain(text: string, marker: string): string {
  return text
    .replace(
      userInfo,
      (_match, slashes: string, info: string) =>
        `${slashes}${info
          .split(':')
          .map((part) => maskValue(part, marker))
          .join(':')}@`,
    )
    .replace(cookiePairs, (_match, start: string, pairs: string) => `${start}${maskValue(pairs, marker)}`)
    .replace(assignment, (_match, start: string, value: string) => {
      const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : ''
      return `${start}${quote}${maskValue(value.slice(quote.length, value.length - quote.length), marker)}${quote}`
    })
}

function redactJson(value: unknown, marker: string): unknown {
  if (typeof value === 'string') return redactText(value, marker)
  if (Array.isArray(value)) return value.map((item) => redactJson(item, marker))
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, isSensitiveName(key) ? hide(entry, marker) : redactJson(entry, marker)]),
  )
}

// What stands under a sensitive name.
function hide(value: unknown, marker: string): unknown {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'string') return maskValue(value, marker)
  if (!isRecord(value) || !isSchema(value)) return marker
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, schemaValue.test(key) ? marker : redactJson(entry, marker)]))
}

function isSchema(value: Record<string, unknown>): boolean {
  return Object.keys(value).every((key) => schemaKeys.has(key) || key.startsWith('x-'))
}

function redactNamed(item: unknown, marker: string): unknown {
  if (!isRecord(item) || typeof item.value !== 'string') return item
  const sensitive = typeof item.name === 'string' && isSensitiveName(item.name)
  return { ...item, value: sensitive ? maskValue(item.value, marker) : redactText(item.value, marker) }
}

function redactAuth(auth: Record<string, unknown>, marker: string): Record<string, unknown> {
  const safe = { ...auth }
  for (const field of (typeof auth.type === 'string' && authSecrets[auth.type]) || []) {
    const value = safe[field]
    if (typeof value === 'string') safe[field] = maskValue(value, marker)
  }
  return safe
}

function redactResponse(response: unknown, marker: string): unknown {
  if (!isRecord(response)) return response
  const hidden = (entry: Record<string, unknown>, ...fields: string[]) => {
    const safe = { ...entry }
    for (const field of fields) {
      const text = safe[field]
      if (typeof text === 'string') safe[field] = redactText(text, marker)
    }
    return safe
  }
  const safe = hidden(response, 'description')
  if (Array.isArray(safe.content)) safe.content = safe.content.map((item) => (isRecord(item) ? hidden(item, 'schema', 'example') : item))
  return safe
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
