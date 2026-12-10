import { type AnyD1Database, drizzle } from 'drizzle-orm/d1'
import * as schema from './schema.ts'

/** Drizzle client over a D1 binding, with every table of the schema available to `db.query`. */
export function createDb(d1: AnyD1Database) {
  return drizzle(d1, { schema })
}

export type Db = ReturnType<typeof createDb>
