// A previewed write waits here until the user approves it. Files, not memory, because every CLI call is its own process.
// They hold collection data, so only the owner can read them.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDirectory } from './store.js'

export const previewLifetimeMs = 10 * 60 * 1000

export function previewStore<T extends { id: string; expiresAt: number }>(folder: string) {
  const directory = () => join(dataDirectory(), folder)
  const path = (id: string) => join(directory(), `${id}.json`)
  const remove = (id: string) => rmSync(path(id), { force: true })

  return {
    remove,
    save(preview: T): void {
      mkdirSync(directory(), { recursive: true, mode: 0o700 })
      for (const name of readdirSync(directory())) {
        const file = join(directory(), name)
        const modified = statSync(file, { throwIfNoEntry: false })?.mtimeMs
        if (modified !== undefined && modified + previewLifetimeMs < Date.now()) rmSync(file, { force: true })
      }
      writeFileSync(path(preview.id), JSON.stringify(preview), { mode: 0o600 })
    },
    // Undefined for a preview that is missing or past its time.
    load(id: string): T | undefined {
      try {
        const preview = JSON.parse(readFileSync(path(id), 'utf8')) as T
        if (preview.expiresAt >= Date.now()) return preview
        remove(id)
        return undefined
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
  }
}
