import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const COMMAND = 'restriflow knowledge pull --dir "$CLAUDE_PROJECT_DIR"'

interface Settings {
  hooks?: { SessionStart?: Array<{ hooks?: Array<{ command?: string }> }> }
}

// Adds a Claude Code SessionStart hook to the person's own project settings. False when it is already there.
export async function installHook(dir: string): Promise<boolean> {
  const path = join(dir, '.claude', 'settings.local.json')
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '{}'
    throw error
  })
  let settings: Settings
  try {
    settings = JSON.parse(text) as Settings
  } catch {
    throw new Error(`${path} is not valid JSON. Fix it, then run this again.`)
  }
  const current = settings.hooks?.SessionStart ?? []
  if (current.some((group) => group.hooks?.some((hook) => hook.command?.includes('restriflow knowledge pull')))) return false
  settings.hooks = { ...settings.hooks, SessionStart: [...current, { hooks: [{ type: 'command', command: COMMAND } as { command: string }] }] }
  await mkdir(join(dir, '.claude'), { recursive: true })
  await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`)
  return true
}
