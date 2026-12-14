import { Command } from 'commander'
import { runCli } from './cli.js'
import { runCloud } from './cloud/cli.js'
import { startMcpServer } from './mcp.js'

const program = new Command()
  .name('restriflow')
  .description('RestriFlow command line: the desktop app and RestriFlow cloud')
  .action(() => program.help())

// The subcommands print their own usage (for example "restriflow desktop help"), so their arguments go through as they are.
program
  .command('desktop')
  .description('the desktop app: tools, call, run')
  .helpOption(false)
  .allowUnknownOption()
  .argument('[args...]')
  .action((args: string[]) => runCli(args))

program
  .command('cloud')
  .description('RestriFlow cloud: login, logout, tools, call')
  .helpOption(false)
  .allowUnknownOption()
  .argument('[args...]')
  .action((args: string[]) => runCloud(args))

program
  .command('mcp')
  .description('start the desktop MCP server (stdio)')
  .action(() => startMcpServer())

// Scripts written before the subcommands existed call the desktop commands directly, for example "restriflow commands".
const known = new Set(['desktop', 'cloud', 'mcp', 'help'])
const args = process.argv.slice(2)
const first = args[0]
const legacyDesktop = first !== undefined && !first.startsWith('-') && !known.has(first)

const run = legacyDesktop ? runCli(args) : program.parseAsync(process.argv)

run.catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
