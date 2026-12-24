/**
 * The marketplace panel demo reuses the production Client CSS verbatim, so
 * the screenshot does not drift from the real interface.
 * Run after changing client.js: node design/sync-ui-css.mjs
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const client = await readFile(path.join(here, '..', 'client.js'), 'utf8')
const match = /const CSS = String\.raw`([\s\S]*?)`\n\n/.exec(client)
if (!match) throw new Error('could not locate the CSS template in client.js')
await writeFile(path.join(here, 'pruner-ui.css'), match[1], 'utf8')
console.log('synced design/pruner-ui.css')
