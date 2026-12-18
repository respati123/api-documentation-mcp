export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.js') && context.parentURL?.startsWith('file:') && !specifier.startsWith('node:')) {
    try {
      return await nextResolve(specifier, context)
    } catch (error) {
      const tsSpecifier = specifier.slice(0, -3) + '.ts'
      return nextResolve(tsSpecifier, context)
    }
  }
  return nextResolve(specifier, context)
}
