import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { checkbox } from '@inquirer/prompts'

const skillNames = ['restriflow-desktop', 'restriflow-cloud']

export function skillRoots(home = homedir(), env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    claude: join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills'),
    // shortcut: Codex marks this folder deprecated but still reads it, switch to ~/.agents/skills when Codex drops it.
    codex: join(env.CODEX_HOME || join(home, '.codex'), 'skills'),
    gemini: join(home, '.gemini', 'skills'),
    agents: join(home, '.agents', 'skills'),
  }
}

export function installSkills(agents: string[], roots = skillRoots()): string[] {
  const unknown = agents.filter((agent) => !Object.hasOwn(roots, agent))
  if (unknown.length || !agents.length) {
    throw new Error(`Unknown agent "${unknown.join(', ')}". Choose from: ${Object.keys(roots).join(', ')}.`)
  }
  return agents.flatMap((agent) =>
    skillNames.map((name) => {
      const folder = join(roots[agent]!, name)
      const file = join(folder, 'SKILL.md')
      const verb = existsSync(file) ? 'Updated' : 'Installed'
      mkdirSync(folder, { recursive: true })
      // skills/ sits next to src/ and dist/, so the same path works from source and from the built bundle.
      writeFileSync(file, readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url)))
      return `${verb} ${file}`
    }),
  )
}

export async function runSkillInstall(agent: string | undefined): Promise<void> {
  const roots = skillRoots()
  let agents = agent?.split(',').map((name) => name.trim()).filter(Boolean)
  if (!agents) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`Pass --agent, for example --agent claude,codex. Choose from: ${Object.keys(roots).join(', ')}.`)
    agents = await checkbox({
      message: 'Install the RestriFlow skills for which agent?',
      choices: Object.entries(roots).map(([value, folder]) => ({ name: `${value}  ${folder}`, value })),
      required: true,
    })
  }
  process.stdout.write(`${installSkills(agents, roots).join('\n')}\n`)
}
