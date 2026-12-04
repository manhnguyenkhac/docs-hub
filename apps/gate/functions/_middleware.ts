// Access gate in front of every file of a page (docs/ARCHITECTURE.md §4.5).
// Implemented in task T3.2; until then it passes requests through and nothing is deployed.
export const onRequest: PagesFunction<Env> = (context) => context.next()
