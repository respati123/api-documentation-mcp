import { z } from 'zod'

// One registry of commands. The CLI (`commands`, `run`), the MCP server, and the app's documentation all read it.
export type Command = {
  id: string
  group: string
  title: string
  description: string
  params: z.ZodObject<z.ZodRawShape>
  readOnly: boolean
  destructive: boolean
  run: (rawInput: unknown) => unknown | Promise<unknown>
}

// Turns zod issues into one readable line per field, so the agent or user sees what to fix.
function parseInput<S extends z.ZodObject<z.ZodRawShape>>(schema: S, rawInput: unknown): z.infer<S> {
  const result = schema.safeParse(rawInput ?? {})
  if (result.success) return result.data
  const lines = result.error.issues.map((issue) => `${issue.path.join('.') || 'params'}: ${issue.message}`)
  throw new Error(`Invalid parameters: ${lines.join('; ')}`)
}

export function defineCommand<S extends z.ZodObject<z.ZodRawShape>>(definition: {
  id: string
  group: string
  title: string
  description: string
  params: S
  readOnly: boolean
  destructive?: boolean
  run: (input: z.infer<S>) => unknown | Promise<unknown>
}): Command {
  return {
    id: definition.id,
    group: definition.group,
    title: definition.title,
    description: definition.description,
    params: definition.params,
    readOnly: definition.readOnly,
    destructive: definition.destructive === true,
    run: (rawInput) => definition.run(parseInput(definition.params, rawInput)),
  }
}

export type ParamInfo = { name: string; type: string; required: boolean; description?: string }

// zod 4 keeps each schema's definition on _zod.def: optional, default, and nullable wrap an innerType, and a transform is a pipe
// whose input is `in`. The names below match what the documentation shows, so the agent sees the same types as before.
type Definition = { type: string; innerType?: z.ZodType; in?: z.ZodType; discriminator?: string }

function definitionOf(schema: z.ZodType): Definition {
  return (schema as unknown as { _zod: { def: Definition } })._zod.def
}

function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema
  for (let depth = 0; depth < 10; depth += 1) {
    const def = definitionOf(current)
    if (def.innerType) current = def.innerType
    else if (def.type === 'pipe' && def.in) current = def.in
    else break
  }
  return current
}

function typeName(schema: z.ZodType): string {
  const def = definitionOf(unwrap(schema))
  if (def.type === 'union' && def.discriminator) return 'discriminatedunion'
  return def.type.toLowerCase()
}

export function describeParams(schema: z.ZodObject<z.ZodRawShape>): ParamInfo[] {
  return Object.entries(schema.shape).map(([name, field]) => {
    const field_ = field as z.ZodType
    return {
      name,
      type: typeName(field_),
      required: !field_.isOptional(),
      ...(field_.description ? { description: field_.description } : {}),
    }
  })
}

export function describeCommand(command: Command) {
  return {
    id: command.id,
    group: command.group,
    title: command.title,
    description: command.description,
    readOnly: command.readOnly,
    destructive: command.destructive,
    params: describeParams(command.params),
  }
}
