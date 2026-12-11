import { spawn } from 'node:child_process'
import { cloudServer, osKeychain, readCredentials, signOut, writeCredentials } from './credentials.js'
import { signIn } from './login.js'
import { callCloudTool, listCloudTools } from './rpc.js'

const usage = `restriflow cloud: sign in to RestriFlow cloud, then run its tools

USAGE:
  restriflow cloud login                      sign in through the browser (also signs in the desktop app)
  restriflow cloud logout                     sign out here and in the desktop app
  restriflow cloud tools [--json]             list the tools this sign-in can run
  restriflow cloud call <tool> [json-args]    run one tool and print its JSON result`

function openInBrowser(url: string): void {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  spawn(opener, args, { stdio: 'ignore', detached: true }).on('error', () => undefined).unref()
}

function parseArgs(text: string | undefined): Record<string, unknown> {
  if (!text) return {}
  try {
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error(`Arguments must be JSON, for example '{"workspaceId":"..."}'.`)
  }
}

// Cloud tools need a sign-in first, so every command except login, logout and help checks for one.
export async function runCloud(args: string[]): Promise<void> {
  const [command, ...rest] = args
  if (!command || command === 'help') {
    process.stdout.write(`${usage}\n`)
    return
  }
  const keychain = await osKeychain()
  if (command === 'login') {
    const portal = new URL(cloudServer())
    // Fails before the browser opens when there is nowhere safe to keep the token.
    keychain(portal.origin)
    const token = await signIn(portal, (url) => {
      process.stdout.write(`Open this link to sign in:\n${url}\n\n`)
      openInBrowser(url)
    })
    writeCredentials(keychain, { server: portal.origin, token })
    process.stdout.write('Signed in successfully.\n')
    return
  }
  if (command === 'logout') {
    const { revoked } = await signOut(keychain)
    process.stdout.write(revoked ? 'Signed out here and in the desktop app.\n' : 'Signed out on this machine. The server could not be reached: revoke the session in the portal.\n')
    return
  }

  const credentials = readCredentials(keychain)
  if (!credentials) throw new Error('Not signed in to RestriFlow cloud. Run: restriflow cloud login')
  if (command === 'tools') {
    const tools = await listCloudTools(credentials)
    if (rest.includes('--json')) process.stdout.write(`${JSON.stringify(tools, null, 2)}\n`)
    else for (const tool of tools) process.stdout.write(`${tool.name}\t${tool.description ?? tool.title ?? ''}\n`)
    return
  }
  if (command === 'call' && rest[0]) {
    const result = await callCloudTool(credentials, rest[0], parseArgs(rest[1]))
    // A plain sentence is printed as it is, and a refusal goes to stderr.
    const output = typeof result.value === 'string' ? result.value : JSON.stringify(result.value, null, 2)
    ;(result.isError ? process.stderr : process.stdout).write(`${output}\n`)
    if (result.isError) process.exitCode = 1
    return
  }
  throw new Error(`Unknown cloud command: ${command}\n\n${usage}`)
}
