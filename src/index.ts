import { readFileSync } from 'node:fs'
import { Command } from 'commander'
import { runCli } from './cli.js'
import { runCloud } from './cloud/cli.js'
import { runKit } from './kit/cli.js'
import { runKnowledge } from './knowledge/cli.js'
import { startMcpServer } from './mcp.js'
import { runSkillInstall } from './skill.js'
import { runStitchkit } from './stitchkit/cli.js'
import { printInstalledVersion, registryUrl, runUpdate } from './update.js'

// package.json sits next to src/ and dist/, so the same path works from source and from the built bundle.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

const program = new Command()
  .name('restriflow')
  .description('RestriFlow command line: the desktop app and RestriFlow cloud')
  .version(version, '-v, --version')
  .action(() => program.help())

// The subcommands print their own usage (for example "restriflow desktop help"), so their arguments go through as they are.
program
  .command('desktop')
  .description('the desktop app: tools, call, run, guide')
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
  .command('kit')
  .description('the agent kit: install, update, push')
  .helpOption(false)
  .allowUnknownOption()
  .argument('[args...]')
  .action((args: string[]) => runKit(args))

program
  .command('knowledge')
  .description('the project knowledge of a workspace: pull')
  .helpOption(false)
  .allowUnknownOption()
  .argument('[args...]')
  .action((args: string[]) => runKnowledge(args))

program
  .command('stitchkit')
  .description('Stitchkit design: tools, call, guide, apply')
  .helpOption(false)
  .allowUnknownOption()
  .argument('[args...]')
  .action((args: string[]) => runStitchkit(args))

program
  .command('update')
  .description(`install the latest restriflow from ${registryUrl}`)
  .action(async () => {
    await runUpdate()
    await printInstalledVersion()
  })

program
  .command('skill')
  .description('agent skills for RestriFlow')
  .command('install')
  .description('install the RestriFlow skills for claude, codex, gemini or agents (~/.agents)')
  .option('-a, --agent <names>', 'comma separated: claude,codex,gemini,agents (asks when omitted)')
  .option('-s, --scope <scope>', 'global (user folder) or project (current folder); asks when omitted, global in scripts')
  .action((options: { agent?: string; scope?: string }) => runSkillInstall(options.agent, options.scope))

program
  .command('mcp')
  .description('start the desktop MCP server (stdio)')
  .action(() => startMcpServer())

// Scripts written before the subcommands existed call the desktop commands directly, for example "restriflow commands".
const known = new Set(['desktop', 'cloud', 'kit', 'knowledge', 'stitchkit', 'mcp', 'update', 'skill', 'help'])
const args = process.argv.slice(2)
const first = args[0]
const legacyDesktop = first !== undefined && !first.startsWith('-') && !known.has(first)

const run = legacyDesktop ? runCli(args) : program.parseAsync(process.argv)

run.catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
