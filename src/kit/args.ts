// Words without a leading -- are positional; --name takes the next word, or is true when none follows.
export function parseArgs(args: string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let index = 0; index < args.length; index++) {
    const word = args[index]
    if (!word.startsWith('--')) {
      positional.push(word)
      continue
    }
    const next = args[index + 1]
    if (next === undefined || next.startsWith('--')) flags[word.slice(2)] = true
    else {
      flags[word.slice(2)] = next
      index++
    }
  }
  return { positional, flags }
}
