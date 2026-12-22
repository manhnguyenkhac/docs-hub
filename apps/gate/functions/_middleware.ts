// Access gate in front of every file of a page (docs/ARCHITECTURE.md §4.5). Pages runs it for every path, `/__hub/*`
// included; the logic lives in src/server/gate.ts.
import { createGate } from '../src/server/gate.ts'

export const onRequest: PagesFunction<Env> = createGate()
