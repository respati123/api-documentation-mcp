import {
  containsReference,
  isReference,
  isResponseReference,
  type RequestReferenceInfo,
  ResponseReferenceError,
  resolveRequestReference,
  resolveResponseReference,
  type SavedResponses,
} from './response-references.js'
import type { RequestAuth, RequestNode } from '../shared/models/api-node.model.js'
import { isRecord } from '../shared/utils/record.js'

export type WorkspaceVariable = {
  id: string
  name: string
  value: string
  secret: boolean
}

export type WorkspaceEnvironment = {
  id: string
  name: string
  variables: WorkspaceVariable[]
}

export type WorkspaceVariables = {
  globals: WorkspaceVariable[]
  environments: WorkspaceEnvironment[]
}

export const workspaceVariablesChangeId = '__workspace_variables__'

// The response. and request. prefixes are reserved for references. A variable with that name is never used.
export function isReservedVariableName(name: string): boolean {
  return isReference(name)
}

export function emptyWorkspaceVariables(): WorkspaceVariables {
  return { globals: [], environments: [] }
}

export function normalizeWorkspaceVariables(value: unknown): WorkspaceVariables {
  if (!isRecord(value)) return emptyWorkspaceVariables()
  const candidate = value
  const normalizeRows = (rows: unknown): WorkspaceVariable[] =>
    Array.isArray(rows)
      ? rows.flatMap((row) => {
          if (!isRecord(row)) return []
          const item = row
          if (typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.value !== 'string') return []
          return [{ id: item.id, name: item.name, value: item.value, secret: item.secret === true }]
        })
      : []
  const environments = Array.isArray(candidate.environments)
    ? candidate.environments.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const item = entry
        if (typeof item.id !== 'string' || typeof item.name !== 'string') return []
        return [{ id: item.id, name: item.name, variables: normalizeRows(item.variables) }]
      })
    : []
  return { globals: normalizeRows(candidate.globals), environments }
}

export function shareableWorkspaceVariables(value: WorkspaceVariables): WorkspaceVariables {
  return {
    globals: value.globals.map((variable) => ({ ...variable, value: variable.secret ? '' : variable.value })),
    environments: value.environments.map((environment) => ({
      ...environment,
      variables: environment.variables.map((variable) => ({ ...variable, value: variable.secret ? '' : variable.value })),
    })),
  }
}

export function preserveLocalSecretValues(shared: WorkspaceVariables, local: WorkspaceVariables): WorkspaceVariables {
  const localValues = new Map<string, string>()
  for (const variable of [...local.globals, ...local.environments.flatMap((environment) => environment.variables)]) {
    if (variable.secret) localValues.set(variable.id, variable.value)
  }
  const restore = (variable: WorkspaceVariable) =>
    variable.secret && localValues.has(variable.id) ? { ...variable, value: localValues.get(variable.id) ?? '' } : variable
  return {
    globals: shared.globals.map(restore),
    environments: shared.environments.map((environment) => ({ ...environment, variables: environment.variables.map(restore) })),
  }
}

export function activeVariableValues(value: WorkspaceVariables, environmentId: string | null): Record<string, string> {
  const values: Record<string, string> = {}
  for (const variable of value.globals) if (variable.name.trim()) values[variable.name.trim()] = variable.value
  const environment = value.environments.find((item) => item.id === environmentId)
  for (const variable of environment?.variables ?? []) if (variable.name.trim()) values[variable.name.trim()] = variable.value
  return values
}

// Replaces variables in the text fields of each auth shape. Type and location are fixed values, so they are left alone.
function replaceAuthVariables(auth: RequestAuth, replace: (value: string) => string): RequestAuth {
  switch (auth.type) {
    case 'none':
      return auth
    case 'bearer':
      return { ...auth, token: replace(auth.token) }
    case 'basic':
      return { ...auth, username: replace(auth.username), password: replace(auth.password) }
    case 'api-key':
      return { ...auth, name: replace(auth.name), value: replace(auth.value) }
  }
}

// Resolves one reference. A request reference needs the request being sent, so it is refused without one.
function resolveReferenceText(reference: string, savedResponses: SavedResponses, info?: RequestReferenceInfo): string {
  if (isResponseReference(reference)) return resolveResponseReference(reference, savedResponses)
  if (!info) throw new ResponseReferenceError('invalid', `The reference "{{${reference}}}" needs the request being sent.`)
  return resolveRequestReference(reference, info)
}

// Fills the references in a variable's value. A reference that is not resolved stays as it is when keepUnresolved is set.
function fillReferences(value: string, savedResponses: SavedResponses, info: RequestReferenceInfo, keepUnresolved: boolean): string {
  return value.replace(/\{\{\s*((?:response|request)\.[^{}]+?)\s*\}\}/g, (match, reference: string) => {
    try {
      return resolveReferenceText(reference.trim(), savedResponses, info)
    } catch (error) {
      if (keepUnresolved && isUnresolved(error)) return match
      throw error
    }
  })
}

function isUnresolved(error: unknown): boolean {
  return error instanceof ResponseReferenceError && (error.code === 'missing-response' || error.code === 'missing-path')
}

// The value a script reads for a variable whose value holds references. Scripts never send requests, so a reference without a saved response gives undefined.
export function resolveVariableValue(value: string, savedResponses: SavedResponses): string | undefined {
  if (!containsReference(value)) return value
  try {
    return value.replace(/\{\{\s*((?:response|request)\.[^{}]+?)\s*\}\}/g, (_match, reference: string) =>
      resolveReferenceText(reference.trim(), savedResponses),
    )
  } catch (error) {
    if (error instanceof ResponseReferenceError) return undefined
    throw error
  }
}

export type ResolveOptions = {
  // Keeps a reference that has no saved response yet as written, so a client code preview can still show the request.
  keepUnresolvedReferences?: boolean
}

export function resolveRequestVariables<T extends RequestNode>(
  request: T,
  values: Record<string, string>,
  savedResponses: SavedResponses = new Map(),
  folder = '',
  options: ResolveOptions = {},
): T {
  const referenceInfo: RequestReferenceInfo = {
    name: request.name,
    folder,
    url: request.url,
    query: request.params ?? [],
    headers: request.headers ?? [],
  }
  const keepUnresolved = options.keepUnresolvedReferences === true
  const replace = (value: string) =>
    value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, rawName: string) => {
      const name = rawName.trim()
      if (isReference(name)) {
        try {
          return resolveReferenceText(name, savedResponses, referenceInfo)
        } catch (error) {
          if (keepUnresolved && isUnresolved(error)) return match
          throw error
        }
      }
      if (!Object.hasOwn(values, name)) throw new Error(`Variable "{{${name}}}" is not defined in the global scope or active environment.`)
      const stored = values[name]
      // A variable whose value is a reference is resolved one level, so the reference inside it is filled too.
      return containsReference(stored) ? fillReferences(stored, savedResponses, referenceInfo, keepUnresolved) : stored
    })
  const auth = request.auth ? replaceAuthVariables(request.auth, replace) : request.auth
  const bodyMode = request.bodyMode ?? (request.body.trim() ? 'json' : 'none')
  const sendsBody = !['GET', 'HEAD'].includes(request.method.toUpperCase()) && bodyMode !== 'none'
  return {
    ...request,
    url: replace(request.url),
    headers: request.headers?.map((header) =>
      header.enabled ? { ...header, name: replace(header.name), value: replace(header.value) } : header,
    ),
    params: request.params?.map((param) => (param.enabled ? { ...param, name: replace(param.name), value: replace(param.value) } : param)),
    auth,
    body: sendsBody ? replace(request.body) : request.body,
    bodyFields: request.bodyFields?.map((field) =>
      sendsBody && field.enabled ? { ...field, name: replace(field.name), value: replace(field.value) } : field,
    ),
    bodyVariables:
      request.bodyVariables === undefined || bodyMode !== 'graphql' || !sendsBody ? request.bodyVariables : replace(request.bodyVariables),
    bodyMimeType:
      request.bodyMimeType === undefined || !sendsBody || !['file', 'other'].includes(bodyMode)
        ? request.bodyMimeType
        : replace(request.bodyMimeType),
  }
}

export function mergeWorkspaceVariables(
  base: WorkspaceVariables,
  local: WorkspaceVariables,
  remote: WorkspaceVariables,
  choice?: 'local' | 'remote',
): { variables: WorkspaceVariables; conflict: boolean } {
  const sharedBase = shareableWorkspaceVariables(base)
  const sharedLocal = shareableWorkspaceVariables(local)
  const sharedRemote = shareableWorkspaceVariables(remote)
  const same = (left: WorkspaceVariables, right: WorkspaceVariables) => JSON.stringify(left) === JSON.stringify(right)
  const conflict = !same(sharedLocal, sharedBase) && !same(sharedRemote, sharedBase) && !same(sharedLocal, sharedRemote)
  const selected = same(sharedLocal, sharedBase)
    ? sharedRemote
    : same(sharedRemote, sharedBase) || same(sharedLocal, sharedRemote) || choice !== 'remote'
      ? sharedLocal
      : sharedRemote
  return { variables: preserveLocalSecretValues(selected, local), conflict }
}

export function workspaceVariablesDiffText(value: WorkspaceVariables | undefined): string {
  return JSON.stringify(shareableWorkspaceVariables(value ?? emptyWorkspaceVariables()), null, 2)
}
