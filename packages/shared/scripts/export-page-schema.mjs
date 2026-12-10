// Writes the JSON Schema of page.json for editors: node scripts/export-page-schema.mjs <output-file>
// Imports TypeScript directly via Node's built-in type stripping (Node >= 22.18; engines require >= 22.22).
// Keep page-meta.ts free of relative imports, or write them with an explicit `.ts` extension.
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { pageMetaJsonSchema } from '../src/page-meta.ts'

const arg = process.argv[2]
if (!arg) {
  console.error('usage: npm run schema:export -w @docs-hub/shared -- <output-file>')
  process.exit(2)
}
// `npm -w` runs inside packages/shared; resolve relative paths from where npm was invoked.
const out = path.resolve(process.env.INIT_CWD ?? process.cwd(), arg)
writeFileSync(out, `${JSON.stringify(pageMetaJsonSchema(), null, 2)}\n`)
console.log(`wrote ${out}`)
