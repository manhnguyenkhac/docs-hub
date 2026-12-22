import type { Context } from 'hono'
import type { z } from 'zod'
import { readBytesCapped } from './read-capped.ts'

/** Far more than the small request bodies read here need; keeps a wrong request cheap (10 ms CPU, D-14). */
const MAX_JSON_BYTES = 16 * 1024

/** The JSON body checked by `schema`; null when it is too large, not JSON or does not match (answer 400). */
export async function readJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  const bytes = await readBytesCapped(c.req.raw.body, MAX_JSON_BYTES)
  if (!bytes) return null
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : null
}
