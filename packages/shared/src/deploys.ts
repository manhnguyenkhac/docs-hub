import { z } from 'zod'
import { isValidSlug } from './slug.ts'

// Contract of POST /api/deploys (T3.6): the deploy-pages workflow reports the result of one page deploy with an API
// token of scope `deploys:report`. Answer: 200 { ok: true }.

const Sha = z.string().regex(/^[0-9a-f]{40}$/)

export const DeployReportSchema = z.strictObject({
  slug: z.string().refine(isValidSlug),
  /** Commit of the content repo that was deployed. */
  commit: Sha,
  /** `git rev-parse <commit>:pages/<slug>`: identifies the deployed content even when later commits touch other pages. */
  tree: Sha,
  status: z.enum(['live', 'failed']),
  deploymentId: z.string().trim().min(1).max(100).optional(),
  url: z
    .url({ protocol: /^https$/ })
    .max(300)
    .optional(),
})
export type DeployReport = z.infer<typeof DeployReportSchema>
