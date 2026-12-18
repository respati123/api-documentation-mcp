import { describe, expect, test } from 'vitest'
import type { SavedResponses } from './response-references.js'
import {
  isReservedVariableName,
  normalizeWorkspaceVariables,
  preserveLocalSecretValues,
  resolveRequestVariables,
  resolveVariableValue,
  shareableWorkspaceVariables,
  type WorkspaceVariables,
} from './workspace-variables.js'
import type { RequestNode } from '../shared/models/api-node.model.js'

const local: WorkspaceVariables = {
  globals: [
    { id: 'g1', name: 'token', value: 'real-token', secret: true },
    { id: 'g2', name: 'host', value: 'example.test', secret: false },
  ],
  environments: [{ id: 'e1', name: 'dev', variables: [{ id: 'e1v', name: 'password', value: 'hunter2', secret: true }] }],
}

describe('shareableWorkspaceVariables', () => {
  test('blanks secret values before the variables leave the device', () => {
    const shared = shareableWorkspaceVariables(local)

    expect(shared.globals[0].value).toBe('')
    expect(shared.environments[0].variables[0].value).toBe('')
  })

  test('keeps values that are not secret', () => {
    expect(shareableWorkspaceVariables(local).globals[1].value).toBe('example.test')
  })
})

describe('preserveLocalSecretValues', () => {
  test('puts back the local secret values that the shared copy blanked', () => {
    const restored = preserveLocalSecretValues(shareableWorkspaceVariables(local), local)

    expect(restored).toEqual(local)
  })
})

describe('normalizeWorkspaceVariables', () => {
  test('drops rows that are missing an id, name, or value', () => {
    const normalized = normalizeWorkspaceVariables({
      globals: [
        { id: 'a', name: 'ok', value: '1' },
        { id: 'b', name: 'no value' },
      ],
    })

    expect(normalized.globals).toEqual([{ id: 'a', name: 'ok', value: '1', secret: false }])
  })

  test('returns empty variables for input that is not an object', () => {
    expect(normalizeWorkspaceVariables('nope')).toEqual({ globals: [], environments: [] })
  })
})

describe('isReservedVariableName', () => {
  test('reserves the response. prefix only', () => {
    expect(isReservedVariableName('response.login')).toBe(true)
    expect(isReservedVariableName('responses')).toBe(false)
    expect(isReservedVariableName('baseUrl')).toBe(false)
  })
})

describe('references in variables', () => {
  const savedLogin = {
    savedAt: '2026-11-10T10:00:00.000Z',
    status: 200,
    statusText: 'OK',
    url: 'https://x.example.com/login',
    headers: {},
    body: '{"data":{"id":7}}',
    truncated: false,
  }
  const saved: SavedResponses = new Map([['login', savedLogin]])
  const requestWith = (url: string): RequestNode =>
    ({ id: 'r', kind: 'request', name: 'Get user', method: 'GET', url, body: '', headers: [] }) as RequestNode

  test('reserves the request. prefix as well as response.', () => {
    expect(isReservedVariableName('request.name')).toBe(true)
    expect(isReservedVariableName('response.login')).toBe(true)
    expect(isReservedVariableName('token')).toBe(false)
  })

  test('fills a reference held by a variable value, but not a plain variable nested in a value', () => {
    const values = { token: '{{response.login.body.$.data.id}}', inner: 'x', outer: '{{inner}}' }

    const resolved = resolveRequestVariables(requestWith('https://x/{{token}}/{{outer}}'), values, saved)

    expect(resolved.url).toBe('https://x/7/{{inner}}')
  })

  test('fills request.name and request.folder from the request being sent', () => {
    const resolved = resolveRequestVariables(requestWith('https://x/{{request.folder}}/{{request.name}}'), {}, saved, 'Users')

    expect(resolved.url).toBe('https://x/Users/Get user')
  })
})

describe('unresolved references', () => {
  const savedLogin = {
    savedAt: '2026-11-10T10:00:00.000Z',
    status: 200,
    statusText: 'OK',
    url: 'https://x.example.com/login',
    headers: {},
    body: '{"data":{"id":7}}',
    truncated: false,
  }
  const saved: SavedResponses = new Map([['login', savedLogin]])
  const requestWith = (url: string): RequestNode =>
    ({ id: 'r', kind: 'request', name: 'Get user', method: 'GET', url, body: '', headers: [] }) as RequestNode

  test('keeps a reference with no saved response as written when asked to, and still refuses it otherwise', () => {
    const request = requestWith('https://x/{{response.never.raw}}/{{response.login.body.$.data.id}}')

    expect(resolveRequestVariables(request, {}, saved, '', { keepUnresolvedReferences: true }).url).toBe(
      'https://x/{{response.never.raw}}/7',
    )
    expect(() => resolveRequestVariables(request, {}, saved)).toThrow('has no saved response yet')
  })

  test('gives a variable value with an unresolved reference as undefined, for a script', () => {
    expect(resolveVariableValue('{{response.login.body.$.data.id}}', saved)).toBe('7')
    expect(resolveVariableValue('{{response.never.raw}}', saved)).toBeUndefined()
    expect(resolveVariableValue('{{request.name}}', saved)).toBeUndefined()
    expect(resolveVariableValue('plain', saved)).toBe('plain')
  })
})
