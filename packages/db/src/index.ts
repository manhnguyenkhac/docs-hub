// Public entry of @docs-hub/db. Apps import the tables, the client and the query helpers from here, so they never
// depend on drizzle-orm directly. Add an operator here when a consumer needs it.
export { and, desc, eq, getTableColumns, getTableName, gt, isNull, or, type SQL, sql } from 'drizzle-orm'
export { getTableConfig } from 'drizzle-orm/sqlite-core'
export { createDb, type Db } from './client.ts'
export * from './enums.ts'
export * from './schema.ts'
export * as schema from './schema.ts'
