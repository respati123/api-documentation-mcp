import { runCli } from './cli.js'
import { runCloud } from './cloud/cli.js'
import { startMcpServer } from './mcp.js'

// No arguments and "mcp" start the desktop MCP server, as this package always has. "cloud" runs the RestriFlow cloud
// commands and "desktop" the desktop commands. Any other arguments stay desktop commands, so existing scripts keep working.
const args = process.argv.slice(2)
const [first, ...rest] = args

const main = args.length === 0 || first === 'mcp' ? startMcpServer() : first === 'cloud' ? runCloud(rest) : runCli(first === 'desktop' ? rest : args)

main.catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
