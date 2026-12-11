import type { CloudCredentials } from './credentials.js'

export interface CloudTool {
  name: string
  title?: string
  description?: string
}

// One JSON-RPC call to the portal's MCP endpoint, with the command line session as the bearer token.
export async function cloudRequest(credentials: CloudCredentials, method: string, params: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const response = await fetch(new URL('/api/mcp', credentials.server), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${credentials.token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const json = (await response.json()) as { result?: Record<string, any>; error?: { message: string } }
  if (json.error) throw new Error(json.error.message)
  return json.result ?? {}
}

export async function listCloudTools(credentials: CloudCredentials): Promise<CloudTool[]> {
  const result = await cloudRequest(credentials, 'tools/list')
  return (result.tools as CloudTool[]) ?? []
}

// A tool answers with its JSON in the text block, and marks a refusal with isError. Some refusals are plain sentences.
export async function callCloudTool(credentials: CloudCredentials, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; value: unknown }> {
  const result = await cloudRequest(credentials, 'tools/call', { name, arguments: args })
  const text = (result.content as Array<{ text: string }> | undefined)?.[0]?.text ?? 'null'
  let value: unknown = text
  try {
    value = JSON.parse(text)
  } catch {}
  return { isError: result.isError === true, value }
}
