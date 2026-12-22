import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { type Tool, type ToolContext, ToolFailure, ToolServer } from './protocol.ts'
import { lineWriter, serveLines } from './stdio.ts'

type Message = Record<string, unknown>

const MODERN = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
}
const INFO = { name: 'thu', title: 'Thử', version: '1.0.0' }
const SERVER_INFO = { 'io.modelcontextprotocol/serverInfo': INFO }

function fakeTool(name: string, call: Tool['call']): Tool {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    call,
  }
}

function setup(tools: Tool[] = []) {
  const sent: Message[] = []
  const logged: string[] = []
  const server = new ToolServer({
    info: INFO,
    instructions: 'Dùng thử.',
    tools,
    send: (message) => sent.push(message),
    log: (message) => logged.push(message),
  })
  const receive = (message: unknown) =>
    server.receive(typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...(message as Message) }))
  /** Sends a request and returns its answer. */
  const ask = async (method: string, params?: unknown, id: string | number = 'q') => {
    receive({ id, method, params })
    return vi.waitFor(() => {
      const answer = sent.find((message) => message.id === id)
      if (!answer) throw new Error('no answer yet')
      sent.splice(sent.indexOf(answer), 1)
      return answer
    })
  }
  return { server, sent, logged, receive, ask }
}

describe('clients with a session (2025-11-25 and earlier)', () => {
  const initialize = (protocolVersion: unknown) => ({
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'client', version: '1' },
  })

  it.each([
    ['2025-11-25', '2025-11-25'],
    ['2025-06-18', '2025-06-18'],
    ['2024-11-05', '2025-11-25'],
    ['2026-07-28', '2025-11-25'],
  ])('answers initialize %s with %s', async (requested, version) => {
    const { ask } = setup()
    expect((await ask('initialize', initialize(requested))).result).toEqual({
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: INFO,
      instructions: 'Dùng thử.',
    })
  })

  it('serves ping at any time, tools only after initialize', async () => {
    const { ask, receive, sent } = setup([fakeTool('a', async () => ({ text: '', structured: {} }))])
    expect(await ask('ping')).toEqual({ jsonrpc: '2.0', id: 'q', result: {} })
    expect(await ask('tools/list')).toMatchObject({
      error: { code: -32602, message: expect.stringMatching(/initialize/) },
    })
    await ask('initialize', initialize('2025-11-25'))
    receive({ method: 'notifications/initialized' })
    const { result } = await ask('tools/list')
    // No fields of the later revision.
    expect(Object.keys(result as Message)).toEqual(['tools'])
    expect(sent).toEqual([])
  })

  it('refuses an initialize without a version', async () => {
    expect(await setup().ask('initialize', {})).toMatchObject({ error: { code: -32602 } })
  })
})

describe('stateless clients (2026-07-28)', () => {
  it('describes itself to server/discover', async () => {
    expect((await setup().ask('server/discover', { _meta: MODERN })).result).toEqual({
      resultType: 'complete',
      supportedVersions: ['2026-07-28'],
      capabilities: { tools: {} },
      instructions: 'Dùng thử.',
      ttlMs: 3_600_000,
      cacheScope: 'public',
      _meta: SERVER_INFO,
    })
  })

  it('lists and calls tools without a handshake', async () => {
    const { ask } = setup([fakeTool('cong', async ({ a }) => ({ text: `${a}`, structured: { a } }))])
    const { result } = await ask('tools/list', { _meta: MODERN })
    expect(result).toMatchObject({ resultType: 'complete', cacheScope: 'public', tools: [{ name: 'cong' }] })
    expect(result).not.toHaveProperty('tools.0.call')
    expect((await ask('tools/call', { _meta: MODERN, name: 'cong', arguments: { a: 1 } })).result).toEqual({
      resultType: 'complete',
      content: [{ type: 'text', text: '1' }],
      structuredContent: { a: 1 },
      isError: false,
      _meta: SERVER_INFO,
    })
  })

  it.each([
    ['an unknown version', { ...MODERN, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' }, -32022],
    ['a version that is not text', { ...MODERN, 'io.modelcontextprotocol/protocolVersion': 1 }, -32602],
    ['missing capabilities', { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }, -32602],
  ])('refuses %s', async (_name, _meta, code) => {
    const { error } = (await setup().ask('tools/list', { _meta })) as { error: Message }
    expect(error.code).toBe(code)
    if (code === -32022) expect(error.data).toEqual({ supported: ['2026-07-28'], requested: '1900-01-01' })
  })

  it('no longer knows ping', async () => {
    expect(await setup().ask('ping', { _meta: MODERN })).toMatchObject({ error: { code: -32601 } })
  })

  it('keeps an empty subscription open until the server stops', async () => {
    const { server, receive, sent } = setup()
    receive({
      id: 7,
      method: 'subscriptions/listen',
      params: { _meta: MODERN, notifications: { toolsListChanged: true } },
    })
    const subscription = { 'io.modelcontextprotocol/subscriptionId': 7 }
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/subscriptions/acknowledged',
      params: { _meta: subscription, notifications: {} },
    })
    await server.close(10_000)
    expect(sent[1]).toEqual({
      jsonrpc: '2.0',
      id: 7,
      result: { resultType: 'complete', _meta: { ...SERVER_INFO, ...subscription } },
    })
  })
})

describe('tool calls', () => {
  it('shows a tool failure to the model and hides an unexpected error', async () => {
    const { ask, logged } = setup([
      fakeTool('refuse', async () => {
        throw new ToolFailure('Không có trang này.')
      }),
      fakeTool('crash', async () => {
        throw new TypeError('secret detail')
      }),
    ])
    const refused = await ask('tools/call', { _meta: MODERN, name: 'refuse' })
    expect(refused.result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Không có trang này.' }] })
    const crashed = await ask('tools/call', { _meta: MODERN, name: 'crash' })
    expect(crashed.error).toEqual({ code: -32603, message: 'Internal error' })
    expect(logged).toEqual(['tools/call failed: TypeError'])
  })

  it.each([
    ['an unknown tool', { name: 'khong-co' }],
    ['arguments that are not an object', { name: 'a', arguments: [1] }],
  ])('answers %s with a protocol error', async (_name, params) => {
    const { ask } = setup([fakeTool('a', async () => ({ text: '', structured: {} }))])
    expect(await ask('tools/call', { _meta: MODERN, ...params })).toMatchObject({ error: { code: -32602 } })
  })

  it('cancels a call and never answers it', async () => {
    let context: ToolContext | undefined
    const { server, receive, sent } = setup([
      fakeTool('slow', (_args, given) => {
        context = given
        return new Promise((_resolve, reject) => given.signal.addEventListener('abort', () => reject(new Error())))
      }),
    ])
    receive({ id: 1, method: 'tools/call', params: { _meta: MODERN, name: 'slow' } })
    receive({ method: 'notifications/cancelled', params: { requestId: 'khac' } })
    expect(context?.signal.aborted).toBe(false)
    receive({ method: 'notifications/cancelled', params: { requestId: 1, reason: 'thôi' } })
    expect(context?.signal.aborted).toBe(true)
    await server.close(10_000)
    expect(sent).toEqual([])
  })

  it('cancels calls that outlive the grace time after the input closed', async () => {
    let aborted = false
    const { server, receive } = setup([
      fakeTool('slow', (_args, { signal }) => {
        signal.addEventListener('abort', () => {
          aborted = true
        })
        return new Promise(() => {})
      }),
    ])
    receive({ id: 1, method: 'tools/call', params: { _meta: MODERN, name: 'slow' } })
    await server.close(1)
    expect(aborted).toBe(true)
  })

  it('reports growing progress only when the client asked for it', async () => {
    const tool = fakeTool('a', async (_args, { progress }) => {
      for (const done of [0, 1, 1, 2]) progress(done, 2, `${done}/2`)
      return { text: '', structured: {} }
    })
    const { ask, sent } = setup([tool])
    await ask('tools/call', { _meta: MODERN, name: 'a' })
    expect(sent).toEqual([])
    await ask('tools/call', { _meta: { ...MODERN, progressToken: 'p' }, name: 'a' })
    expect(sent.map((message) => message.params)).toEqual(
      [0, 1, 2].map((progress) => ({ progressToken: 'p', progress, total: 2, message: `${progress}/2` })),
    )
  })
})

describe('broken input', () => {
  it.each([
    ['text that is not JSON', '{', -32700],
    ['a batch', '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', -32600],
    ['another JSON-RPC version', '{"jsonrpc":"1.0","id":1,"method":"ping"}', -32600],
    ['a null id', '{"jsonrpc":"2.0","id":null,"method":"ping"}', -32600],
  ])('answers %s without an id', (_name, line, code) => {
    const { receive, sent } = setup()
    receive(line)
    expect(sent).toMatchObject([{ jsonrpc: '2.0', error: { code } }])
    expect(sent[0]).not.toHaveProperty('id')
  })

  it.each([
    ['no method', '{"jsonrpc":"2.0","id":5}', -32600],
    ['params that are not an object', '{"jsonrpc":"2.0","id":5,"method":"ping","params":[1]}', -32602],
    ['an unknown method', '{"jsonrpc":"2.0","id":5,"method":"toString","params":{}}', -32602],
  ])('answers %s with its id', async (_name, line, code) => {
    const { receive, sent } = setup()
    receive(line)
    await vi.waitFor(() => expect(sent).toMatchObject([{ id: 5, error: { code } }]))
  })

  it('stays silent on responses and unknown notifications', async () => {
    const { server, receive, sent } = setup()
    receive({ id: 1, result: {} })
    receive({ method: 'notifications/roots/list_changed' })
    receive({ method: 'notifications/cancelled', params: { requestId: null } })
    await server.close(0)
    expect(sent).toEqual([])
  })

  it('refuses an id that is still in use', async () => {
    const { receive, sent } = setup([fakeTool('slow', () => new Promise(() => {}))])
    receive({ id: 1, method: 'tools/call', params: { _meta: MODERN, name: 'slow' } })
    receive({ id: 1, method: 'tools/list', params: { _meta: MODERN } })
    expect(sent).toMatchObject([{ id: 1, error: { code: -32600 } }])
  })
})

describe('serveLines', () => {
  it('splits only at line feeds, across chunks and inside characters, and reads a last line without one', async () => {
    const input = new PassThrough()
    const { server, sent } = setup()
    const served = serveLines(server, input)
    // U+2028 may stand unescaped in JSON; node:readline would cut the message there.
    const first = Buffer.from('{"jsonrpc":"2.0","id":"ế ","method":"ping"}\r\n\n')
    for (const byte of first) input.write(Buffer.of(byte))
    input.end('{"jsonrpc":"2.0","id":2,"method":"ping"}')
    await served
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 'ế ', result: {} },
      { jsonrpc: '2.0', id: 2, result: {} },
    ])
  })

  it('skips a line that is too long and goes on', async () => {
    const input = new PassThrough()
    const { server, sent } = setup()
    const served = serveLines(server, input, 50)
    input.write('x'.repeat(40))
    input.write('x'.repeat(40))
    input.end('\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n')
    await served
    expect(sent).toMatchObject([{ error: { code: -32600, message: expect.stringMatching(/too long/) } }, { id: 2 }])
  })
})

it('writes one line per message and hides what must not be shown', () => {
  const output = new PassThrough()
  const send = lineWriter(output, (line) => line.replaceAll('bi-mat', '***'))
  send({ text: 'một\nhai bi-mat' })
  expect(String(output.read())).toBe('{"text":"một\\nhai ***"}\n')
})
