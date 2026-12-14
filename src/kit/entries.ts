// The kit items as the portal sends them with their files. A role's AGENTS.md and rules.md are always-loaded rules; skills
// and workflows are folders the agent loads on demand. The portal's zip lays out the same paths.
export type KitLayout = 'claude' | 'agents'

export interface KitItem {
  kind: 'role' | 'skill' | 'workflow'
  role: string
  name: string
  files: Record<string, string>
}

export function layoutRoot(layout: KitLayout): string {
  return layout === 'claude' ? '.claude' : '.agents'
}

export function kitEntries(items: KitItem[], layout: KitLayout): Record<string, string> {
  const root = layoutRoot(layout)
  const entries: Record<string, string> = {}
  for (const item of items) {
    if (item.kind === 'role') {
      if (item.role === 'common') entries[`${root}/rules/restriflow/common.md`] = item.files['rules.md'] ?? ''
      else {
        if (item.files['AGENTS.md'] !== undefined) entries[`${root}/rules/restriflow/${item.role}-agent.md`] = item.files['AGENTS.md']
        entries[`${root}/rules/restriflow/${item.role}.md`] = item.files['rules.md'] ?? ''
        for (const [path, text] of Object.entries(item.files)) {
          if (path.startsWith('rules/')) entries[`${root}/rules/restriflow/${item.role}/${path.slice('rules/'.length)}`] = text
        }
      }
      continue
    }
    for (const [path, text] of Object.entries(item.files)) entries[`${root}/skills/${item.name}/${path}`] = text
  }
  return entries
}
