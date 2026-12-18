import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { checkbox, select } from '@inquirer/prompts'

const skillNames = ['restriflow-desktop', 'restriflow-cloud', 'restriflow-stitchkit']

export function skillRoots(home = homedir(), env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    claude: join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'skills'),
    // shortcut: Codex marks this folder deprecated but still reads it, switch to ~/.agents/skills when Codex drops it.
    codex: join(env.CODEX_HOME || join(home, '.codex'), 'skills'),
    gemini: join(home, '.gemini', 'skills'),
    agents: join(home, '.agents', 'skills'),
  }
}

// A project install uses the same folder names under the project, so the user-level env overrides do not apply.
export function rootsFor(scope: string, cwd = process.cwd()): Record<string, string> {
  if (scope === 'global') return skillRoots()
  if (scope === 'project') return skillRoots(cwd, {})
  throw new Error(`Unknown scope "${scope}". Choose global or project.`)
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

export async function runSkillInstall(agent: string | undefined, scope: string | undefined): Promise<void> {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
  // Scripts that pass no --scope keep the global install they had before the option existed.
  const picked = scope ?? (interactive ? await select({
    message: 'Install where?',
    choices: [
      { name: 'global  for every project of this user', value: 'global' },
      { name: `project  only ${process.cwd()}`, value: 'project' },
    ],
  }) : 'global')
  const roots = rootsFor(picked)
  let agents = agent?.split(',').map((name) => name.trim()).filter(Boolean)
  if (!agents) {
    if (!interactive) throw new Error(`Pass --agent, for example --agent claude,codex. Choose from: ${Object.keys(roots).join(', ')}.`)
    agents = await checkbox({
      message: 'Install the RestriFlow skills for which agent?',
      choices: Object.entries(roots).map(([value, folder]) => ({ name: `${value}  ${folder}`, value })),
      required: true,
    })
  }
  process.stdout.write(`${installSkills(agents, roots).join('\n')}\n`)
}
