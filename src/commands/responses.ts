import { z } from 'zod'
import { isSensitiveName, maskSecret, redactBody, sanitizeUrl } from '../redact.js'
import { defineCommand } from '../registry.js'
import { deleteSavedResponse, listSavedResponses, readSavedResponse } from '../saved-responses.js'
import { dataDirectory, readWorkspace } from '../store.js'
import { findRequest, requestList } from '../tree.js'

const workspaceId = z.string().min(1).describe('Workspace id from workspace.list')
const requestId = z.string().min(1).describe('Request id from tree.get')
const environmentId = z
  .string()
  .min(1)
  .nullable()
  .optional()
  .describe('Environment id; defaults to the active one, or null for none. Each environment keeps its own saved responses.')
const maxShownBodyChars = 20_000

// A saved response belongs to one environment. Without an id, the one the app has active is used, as request.send does.
function environmentFor(workspaceId: string, given: string | null | undefined): string | null {
  if (given !== undefined) return given
  return readWorkspace(workspaceId).workspace.activeEnvironmentId ?? null
}

export const responseCommands = [
  defineCommand({
    id: 'response.list',
    group: 'response',
    title: 'List saved responses',
    description:
      'List the saved responses of a workspace in one environment, without their bodies. A saved response is the last 2xx response of a request, kept so other requests can use {{response.<requestId>.body.$.path}}.',
    params: z.object({ workspaceId, environmentId }),
    readOnly: true,
    run: async ({ workspaceId: id, environmentId: given }) => {
      const { workspace } = readWorkspace(id)
      const environment = environmentFor(id, given)
      const saved = await listSavedResponses(dataDirectory(), id, environment)
      const names = new Map(requestList(workspace.tree).map((request) => [request.id, request.name]))
      return {
        environmentId: environment,
        responses: saved.map((item) => ({ ...item, requestName: names.get(item.requestId) ?? null })),
      }
    },
  }),
  defineCommand({
    id: 'response.get',
    group: 'response',
    title: 'Read a saved response',
    description:
      'Read the saved response of one request in one environment. Tokens in headers and JSON bodies are hidden, and the body is cut at 20000 characters. Use it to see which JSON paths a reference can read.',
    params: z.object({ workspaceId, requestId, environmentId }),
    readOnly: true,
    run: async ({ workspaceId: id, requestId: request, environmentId: given }) => {
      const { workspace } = readWorkspace(id)
      findRequest(workspace.tree, request)
      const environment = environmentFor(id, given)
      const saved = await readSavedResponse(dataDirectory(), id, request, environment)
      if (!saved) throw new Error(`Request "${request}" has no saved response in this environment. Send it with request.send first.`)
      return {
        requestId: request,
        environmentId: environment,
        savedAt: saved.savedAt,
        status: saved.status,
        statusText: saved.statusText,
        url: sanitizeUrl(saved.url),
        headers: Object.fromEntries(Object.entries(saved.headers).map(([name, value]) => [name, isSensitiveName(name) ? maskSecret(value) : sanitizeUrl(value)])),
        body: redactBody(saved.body.length > maxShownBodyChars ? saved.body.slice(0, maxShownBodyChars) : saved.body),
        bodyTruncated: saved.truncated || saved.body.length > maxShownBodyChars,
      }
    },
  }),
  defineCommand({
    id: 'response.delete',
    group: 'response',
    title: 'Delete a saved response',
    description:
      'Delete the saved response of one request in one environment. A reference to it waits until the request is sent again. Requires confirm=true after the user confirms.',
    params: z.object({ workspaceId, requestId, environmentId, confirm: z.literal(true).describe('Must be true; ask the user first') }),
    readOnly: false,
    destructive: true,
    run: async ({ workspaceId: id, requestId: request, environmentId: given }) => {
      readWorkspace(id)
      const environment = environmentFor(id, given)
      const deleted = await deleteSavedResponse(dataDirectory(), id, request, environment)
      return { deleted, requestId: request, environmentId: environment }
    },
  }),
]
