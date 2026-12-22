import { createDb } from '@docs-hub/db'
import { DeployReportSchema } from '@docs-hub/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../auth/middleware.ts'
import { apiError } from '../lib/api-error.ts'
import { recordDeploy } from '../lib/deploy-report.ts'
import { readJsonBody } from '../lib/json-body.ts'

// Deploy reports of the deploy-pages workflow (contract in @docs-hub/shared deploys.ts). requireOwner only lets a token
// of scope `deploys:report` reach this route (TOKEN_ROUTES).
export const deploysRoutes = new Hono<AppEnv>()

deploysRoutes.post('/', async (c) => {
  const report = await readJsonBody(c, DeployReportSchema)
  if (!report) return apiError(c, 400, 'bad_request', 'Invalid deploy report')
  await recordDeploy(createDb(c.env.DB), report)
  return c.json({ ok: true })
})
