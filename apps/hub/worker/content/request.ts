import { COMMIT_SHA_PATTERN, isValidSlug } from '@docs-hub/shared'
import type { z } from 'zod'
import { readBytesCapped } from '../lib/read-capped.ts'
import { ContentError } from './errors.ts'

// Checks of everything the content routes take from a request, before any of it reaches a GitHub path.

/** A slug from the URL; one that can never be a page is simply not found. */
export function pageSlug(value: string): string {
  if (!isValidSlug(value)) throw new ContentError('page_not_found')
  return value
}

export function gitSha(value: string, missing: 'version_not_found' | 'blob_not_found'): string {
  if (!COMMIT_SHA_PATTERN.test(value)) throw new ContentError(missing)
  return value
}

/** The JSON body checked with `schema`; one larger than `maxBytes` is refused without parsing it. */
export async function jsonBody<T>(request: Request, schema: z.ZodType<T>, maxBytes: number): Promise<T> {
  const bytes = await readBytesCapped(request.body, maxBytes)
  if (bytes === null) throw new ContentError('bad_request')
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new ContentError('bad_request')
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new ContentError('bad_request')
  return parsed.data
}
