import type { Readable, Writable } from 'node:stream'
import { HubClient, hubConfigFrom, tokenHider } from '@docs-hub/cli'
import { ToolServer } from './protocol.ts'
import { lineWriter, serveLines } from './stdio.ts'
import { createTools, INSTRUCTIONS } from './tools.ts'

const INFO = { name: 'docs-hub', title: 'docs-hub', version: '1.0.0' }

export interface Streams {
  env: Record<string, string | undefined>
  stdin: Readable
  stdout: Writable
  stderr: Writable
}

/** Serves MCP over stdin and stdout until the client closes stdin. */
export async function main({ env, stdin, stdout, stderr }: Streams): Promise<void> {
  const server = new ToolServer({
    info: INFO,
    instructions: INSTRUCTIONS,
    // The environment is read per call: a missing setting is then an answer the user sees, not a server that won't start.
    tools: createTools((signal) => new HubClient(hubConfigFrom(env), signal)),
    send: lineWriter(stdout, tokenHider(env)),
    log: (message) => stderr.write(`docs-hub-mcp: ${message}\n`),
  })
  await serveLines(server, stdin)
}
