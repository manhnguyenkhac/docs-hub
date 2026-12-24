import { createDb } from '@docs-hub/db'
import { AccessLogQuerySchema, type AccessLogResponse } from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { readAccessLog } from '../lib/access-log.ts'
import { apiError } from '../lib/api-error.ts'

// What the gate wrote about visits and refusals (contract in @docs-hub/shared access-log.ts). Owner session only: the
// path is not in TOKEN_ROUTES.

export const accessLogRoutes = new Hono<AppEnv>().get('/', async (c) => {
  const query = AccessLogQuerySchema.safeParse(c.req.query())
  if (!query.success) return apiError(c, 400, 'bad_request', 'Invalid filter or cursor')
  return c.json<AccessLogResponse>(await readAccessLog(createDb(c.env.DB), query.data, Date.now()))
})
