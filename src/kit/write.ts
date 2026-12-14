import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Writes the files whose text differs from what is on disk, and returns their paths. A file that already has the text is left alone.
export async function writeChangedFiles(dir: string, entries: Record<string, string>): Promise<string[]> {
  const changed: string[] = []
  for (const [path, text] of Object.entries(entries)) {
    const target = join(dir, path)
    if ((await readFile(target, 'utf8').catch(() => undefined)) === text) continue
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, text)
    changed.push(path)
  }
  return changed
}
