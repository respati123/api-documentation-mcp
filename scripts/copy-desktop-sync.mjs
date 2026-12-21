// Copies the desktop app's sync logic, and its tests, into src/sync/desktop. The files are not edited here:
// change them in the desktop app, then run `node scripts/copy-desktop-sync.mjs [path to the desktop repo]`.
// Only the "@/..." imports are rewritten, because Node needs relative paths. Add --check to compare without writing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'

const files = [
  'features/collection/lib/tree-normalize.ts',
  'features/collection/lib/tree-normalize.test.ts',
  'features/request/lib/body-content-type.ts',
  'features/request/lib/curl.ts',
  'features/request/lib/url-params.ts',
  'features/sync/lib/push-commits.ts',
  'features/sync/lib/push-commits.test.ts',
  'features/sync/lib/rebase.ts',
  'features/sync/lib/rebase.test.ts',
  'features/sync/models/cloud-workspace.model.ts',
  'features/sync/workflows/pull-workflow.ts',
  'features/sync/workflows/pull-workflow.test.ts',
  'features/sync/workflows/push-workflow.ts',
  'features/sync/workflows/push-workflow.test.ts',
  'lib/merge.test.ts',
  'lib/merge.ts',
  'lib/openapi.ts',
  'lib/response-references.ts',
  'lib/tree-order.ts',
  'lib/workspace-changes.ts',
  'lib/workspace-changes.test.ts',
  'lib/workspace-variables.ts',
  'lib/workspace-variables.test.ts',
  'shared/models/api-node.model.ts',
  'shared/utils/record.ts',
]
// Folder imports resolve to the small index files written by hand in src/sync/desktop.
const folders = new Set(['features/collection', 'features/request'])

const args = process.argv.slice(2)
const check = args.includes('--check')
const source = join(resolve(args.find((arg) => !arg.startsWith('--')) ?? '../desktop'), 'src/renderer/src')
if (!existsSync(source)) throw new Error(`Desktop source not found at ${source}`)

const stale = []
for (const file of files) {
  const text = readFileSync(join(source, file), 'utf8').replace(/(from\s+|import\()'@\/([^']+)'/g, (_match, keyword, target) => {
    const path = posix.relative(posix.dirname(file), folders.has(target) ? `${target}/index` : target)
    return `${keyword}'${path.startsWith('.') ? path : `./${path}`}.js'`
  })
  const destination = join('src/sync/desktop', file)
  if (check) {
    if (!existsSync(destination) || readFileSync(destination, 'utf8') !== text) stale.push(file)
    continue
  }
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, text)
}
if (stale.length) {
  console.error(`Different from the desktop app:\n  ${stale.join('\n  ')}`)
  process.exitCode = 1
}
