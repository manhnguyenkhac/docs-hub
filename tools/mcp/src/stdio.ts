import type { Readable, Writable } from 'node:stream'
import { safeJson } from '@docs-hub/cli'
import type { ToolServer } from './protocol.ts'

/** Room for a page given inline; a longer line is skipped, so it cannot fill the memory. */
export const MAX_LINE_LENGTH = 64 * 1024 * 1024
/** Clients kill a server that is still there about two seconds after they closed its input. */
const GRACE_MS = 1500

/**
 * Feeds the server one line at a time until the input ends. Not `node:readline`: it also splits at U+2028 and U+2029,
 * which may stand unescaped inside a JSON string.
 */
export async function serveLines(server: ToolServer, input: Readable, maxLength = MAX_LINE_LENGTH): Promise<void> {
  input.setEncoding('utf8') // keeps characters whole when a chunk ends in the middle of one
  let parts: string[] = []
  let length = 0
  const add = (part: string) => {
    length += part.length
    if (length <= maxLength) parts.push(part)
    else parts = []
  }
  const finish = () => {
    const line = parts.join('')
    if (length > maxLength) server.refuse('the line is too long')
    else if (line.trim() !== '') server.receive(line)
    parts = []
    length = 0
  }
  try {
    for await (const chunk of input as AsyncIterable<string>) {
      const pieces = chunk.split('\n')
      for (const [index, piece] of pieces.entries()) {
        add(piece)
        if (index < pieces.length - 1) finish()
      }
    }
  } catch {
    // A broken pipe ends the session like a closed one.
  }
  finish()
  await server.close(GRACE_MS)
}

/** Writes one message per line (JSON escapes every line break, U+2028 too), each passed through `hide`. */
export function lineWriter(
  output: Writable,
  hide: (line: string) => string,
): (message: Record<string, unknown>) => void {
  // The client may be gone while an answer is still written.
  output.on('error', () => {})
  return (message) => output.write(`${hide(safeJson(message))}\n`)
}
