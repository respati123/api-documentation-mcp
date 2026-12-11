import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { allCommands, executeCommand } from './commands/index.js'
import { describeCommand } from './registry.js'
import { mcpCommands, missingTargetConfirmation, missingVariableRevision } from './mcp-surface.js'
import { createGuideGate, guideText } from './guide.js'

// Tool names cannot contain dots in every MCP client, so "request.send" is exposed as "request_send".
const toolName = (commandId: string) => commandId.replace(/\./g, '_')

// Older tool names keep working for clients configured before the command registry existed.
const legacyTools: Record<string, string> = {
  list_workspaces: 'workspace.list',
  get_collection_tree: 'tree.get',
  search_requests: 'request.search',
  get_request: 'request.get',
  preview_changes: 'changes.preview',
  apply_changes: 'changes.apply',
}

const instructions =
  'Drive the API Documentation desktop app: list workspaces, read and change collections, requests, environments, and variables, and send requests. Call list_commands first to see every command and its parameters. Search and read requests before changing them. Record known route, parameters, headers, body, auth, and response contracts, and do not invent missing details. Write request documentation as guide sections 5 and 5a describe, from the backend code. Use {{baseUrl}} or other descriptive {{variableName}} references for environment-specific values, and {{accessToken}} for credentials. Never write a real secret: secret variables are created empty, and their values are entered in the desktop app. Changes to collections go through changes.preview; render the diff in chat (workspace, full collection paths, before and after for each field, nested deletion impact), ask the user to approve that exact preview, and stop. Never call changes.apply in the same turn as the preview. Commit, pull, and push with the sync tools; a push and a conflict resolution are previewed, approved by the user, and only then applied. Destructive commands require confirm=true, which is only set after the user explicitly confirms. Call guide before the first change: write commands are refused until it has been read in this session.'

export async function startMcpServer(): Promise<void> {
  const server = new McpServer({ name: 'RestriFlow-Desktop', version: '0.4.2' }, { instructions })
  const guide = createGuideGate()

  const register = (name: string, commandId: string, title: string, description: string) => {
    const command = allCommands.find((item) => item.id === commandId)
    if (!command) throw new Error(`Command ${commandId} is not registered.`)
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: command.params,
        annotations: { readOnlyHint: command.readOnly, destructiveHint: command.destructive, openWorldHint: command.id === 'request.send' },
      },
      async (params: unknown) => {
        const input = (params ?? {}) as Record<string, unknown>
        const refusal = guide.refusal(command) ?? missingTargetConfirmation(commandId, input) ?? missingVariableRevision(commandId, input)
        if (refusal) throw new Error(refusal)
        return { content: [{ type: 'text' as const, text: JSON.stringify(await executeCommand(commandId, params), null, 2) }] }
      },
    )
  }

  for (const command of mcpCommands()) {
    register(toolName(command.id), command.id, command.title, command.description)
  }
  for (const [name, commandId] of Object.entries(legacyTools)) {
    const command = allCommands.find((item) => item.id === commandId)
    if (command) register(name, commandId, command.title, `${command.description} (Same as ${toolName(commandId)}.)`)
  }
  server.registerTool(
    'guide',
    {
      title: 'Guide',
      description: 'The rules for changing the app safely: read first, preview before apply, confirm deletes, and never write a secret. Read it before any write.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      guide.markRead()
      return { content: [{ type: 'text' as const, text: guideText }] }
    },
  )
  server.registerTool(
    'list_commands',
    {
      title: 'List commands',
      description: 'List every desktop app command with its parameters and whether it is read-only or destructive.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(mcpCommands().map(describeCommand), null, 2) }] }),
  )

  await server.connect(new StdioServerTransport())
}
