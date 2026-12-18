// Lets `node --experimental-strip-types --import ./dev-loader.mjs src/index.ts` run the source directly.
// Source imports end in `.js`, but the files on disk are `.ts`, so this maps the one to the other.
import { register } from 'node:module'

register(new URL('./dev-loader-hooks.mjs', import.meta.url))
