// The part of the Model Context Protocol this server needs: JSON-RPC 2.0 and tools. Written by hand because the official
// SDK would be a new dependency. It serves both kinds of clients:
// - revision 2026-07-28, stateless: every request names its protocol version and client capabilities in `_meta`;
// - 2025-11-25 and 2025-06-18: a session opened by `initialize`.
// Specification: https://modelcontextprotocol.io/specification/2026-07-28 (basic/versioning, basic/transports/stdio).

export const MODERN_VERSION = '2026-07-28'
/** Versions negotiated by `initialize`, newest first. */
export const SESSION_VERSIONS = ['2025-11-25', '2025-06-18'] as const

const VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities'
const SERVER_INFO_KEY = 'io.modelcontextprotocol/serverInfo'
const SUBSCRIPTION_KEY = 'io.modelcontextprotocol/subscriptionId'

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
const UNSUPPORTED_VERSION = -32022

/** The tool list changes only with a new release of the server, which a client has to restart anyway. */
const LIST_TTL_MS = 60 * 60 * 1000

type Json = Record<string, unknown>
type RequestId = string | number

export interface ToolResult {
  text: string
  structured: Json
}

export interface ToolContext {
  /** Aborted when the client cancels the call or goes away. */
  signal: AbortSignal
  progress(done: number, total: number, message: string): void
}

/** What `tools/list` shows of a tool. */
export interface ToolDefinition {
  name: string
  title: string
  description: string
  inputSchema: Json
  outputSchema: Json
  annotations: {
    readOnlyHint: boolean
    destructiveHint: boolean
    idempotentHint: boolean
    openWorldHint: boolean
  }
}

export interface Tool extends ToolDefinition {
  /** Checks the arguments itself. A thrown ToolFailure is shown to the model, so it can correct the call. */
  call(args: Json, context: ToolContext): Promise<ToolResult>
}

/** A refused or failed tool call; the message is shown to the model. */
export class ToolFailure extends Error {
  override readonly name = 'ToolFailure'
}

/** A broken request, answered with a JSON-RPC error. */
class ProtocolError extends Error {
  readonly code: number
  readonly data: Json | undefined

  constructor(code: number, message: string, data?: Json) {
    super(message)
    this.code = code
    this.data = data
  }
}

export interface ServerOptions {
  info: { name: string; title: string; version: string }
  instructions: string
  tools: Tool[]
  send(message: Json): void
  /** Names and codes only: never arguments, page content or secrets. */
  log(message: string): void
}

const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const isRequestId = (value: unknown): value is RequestId => typeof value === 'string' || Number.isInteger(value)

export class ToolServer {
  readonly #options: ServerOptions
  readonly #running = new Map<RequestId, { abort: AbortController; done: Promise<void> }>()
  readonly #closing = new AbortController()
  /** True once the client opened a session with `initialize`. */
  #session = false

  constructor(options: ServerOptions) {
    this.#options = options
  }

  /** Handles one line of input. Requests run side by side; their answers are sent when they are ready. */
  receive(line: string): void {
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      this.#sendError(undefined, new ProtocolError(PARSE_ERROR, 'Parse error: the line is not valid JSON'))
      return
    }
    if (!isObject(message) || message.jsonrpc !== '2.0' || ('id' in message && !isRequestId(message.id))) {
      this.refuse('not a JSON-RPC 2.0 message with a string or integer id (batches are not supported)')
      return
    }
    const { id, method } = message as { id?: RequestId; method?: unknown }
    if (typeof method !== 'string') {
      // This server sends no requests, so an answer belongs to nothing.
      if ('result' in message || 'error' in message) this.#options.log('ignored a response')
      else this.#sendError(id, new ProtocolError(INVALID_REQUEST, 'Invalid request: method is missing'))
      return
    }
    if (id === undefined) this.#notification(method, message.params)
    else this.#start(id, method, message.params)
  }

  /** Answers input that never became a message, such as a line over the size limit. */
  refuse(reason: string): void {
    this.#sendError(undefined, new ProtocolError(INVALID_REQUEST, `Invalid request: ${reason}`))
  }

  /** Ends subscriptions, waits for the other running requests, at most `graceMs`, then cancels the rest. */
  async close(graceMs: number): Promise<void> {
    this.#closing.abort()
    const running = [...this.#running.values()]
    let timer: NodeJS.Timeout | undefined
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, graceMs)
    })
    await Promise.race([Promise.all(running.map(({ done }) => done)), grace])
    clearTimeout(timer)
    for (const { abort } of running) abort.abort()
  }

  #notification(method: string, params: unknown): void {
    // `notifications/initialized` needs no action and unknown notifications are ignored, as the protocol asks.
    if (method !== 'notifications/cancelled' || !isObject(params) || !isRequestId(params.requestId)) return
    this.#running.get(params.requestId)?.abort.abort()
  }

  #start(id: RequestId, method: string, params: unknown): void {
    if (this.#running.has(id)) {
      this.#sendError(id, new ProtocolError(INVALID_REQUEST, 'Invalid request: this id is still in use'))
      return
    }
    const abort = new AbortController()
    const done = this.#answer(id, method, params, abort.signal).then(
      (result) => {
        // A cancelled request gets no answer.
        if (!abort.signal.aborted) this.#options.send({ jsonrpc: '2.0', id, result })
      },
      (error: unknown) => {
        if (abort.signal.aborted) return
        if (!(error instanceof ProtocolError)) {
          this.#options.log(`${method} failed: ${error instanceof Error ? error.name : 'unknown error'}`)
        }
        this.#sendError(
          id,
          error instanceof ProtocolError ? error : new ProtocolError(INTERNAL_ERROR, 'Internal error'),
        )
      },
    )
    this.#running.set(id, { abort, done: done.finally(() => this.#running.delete(id)) })
  }

  #sendError(id: RequestId | undefined, error: ProtocolError): void {
    const { code, message, data } = error
    // MCP leaves the id out when it could not be read, where plain JSON-RPC would send null.
    this.#options.send({
      jsonrpc: '2.0',
      ...(id === undefined ? {} : { id }),
      error: { code, message, ...(data ? { data } : {}) },
    })
  }

  async #answer(id: RequestId, method: string, params: unknown = {}, signal: AbortSignal): Promise<Json> {
    if (!isObject(params)) throw new ProtocolError(INVALID_PARAMS, 'Invalid params: expected an object')
    if (method === 'initialize') return this.#initialize(params)
    const meta = isObject(params._meta) ? params._meta : {}
    if (!(VERSION_KEY in meta)) return this.#sessionRequest(method, params, meta, signal)
    checkRequestMeta(meta)
    const serverInfo = { [SERVER_INFO_KEY]: this.#options.info }
    if (method === 'subscriptions/listen') {
      await this.#listen(id, signal)
      return { resultType: 'complete', _meta: { ...serverInfo, [SUBSCRIPTION_KEY]: id } }
    }
    const result =
      method === 'server/discover' ? this.#discover() : await this.#toolRequest(method, params, meta, signal)
    return {
      resultType: 'complete',
      ...result,
      // Both answers are the same for everyone and hold no page data.
      ...(method === 'tools/call' ? {} : { ttlMs: LIST_TTL_MS, cacheScope: 'public' }),
      _meta: serverInfo,
    }
  }

  #initialize(params: Json): Json {
    const { protocolVersion } = params
    if (typeof protocolVersion !== 'string') {
      throw new ProtocolError(INVALID_PARAMS, 'Invalid params: protocolVersion is missing')
    }
    this.#session = true
    const version = SESSION_VERSIONS.find((supported) => supported === protocolVersion) ?? SESSION_VERSIONS[0]
    const { info, instructions } = this.#options
    return { protocolVersion: version, capabilities: { tools: {} }, serverInfo: info, instructions }
  }

  #sessionRequest(method: string, params: Json, meta: Json, signal: AbortSignal): Json | Promise<Json> {
    if (method === 'ping') return {}
    if (!this.#session) {
      throw new ProtocolError(
        INVALID_PARAMS,
        `Invalid params: _meta["${VERSION_KEY}"] is missing (${MODERN_VERSION}); clients of ${SESSION_VERSIONS[0]} and earlier must send initialize first`,
      )
    }
    return this.#toolRequest(method, params, meta, signal)
  }

  #discover(): Json {
    // Only the versions a request may name in `_meta`; the older ones are negotiated by `initialize`.
    return {
      supportedVersions: [MODERN_VERSION],
      capabilities: { tools: {} },
      instructions: this.#options.instructions,
    }
  }

  /**
   * Nothing this server could announce ever changes, so a subscription is acknowledged as empty and stays open until
   * the client cancels it or the server stops.
   */
  async #listen(id: RequestId, signal: AbortSignal): Promise<void> {
    this.#options.send({
      jsonrpc: '2.0',
      method: 'notifications/subscriptions/acknowledged',
      params: { _meta: { [SUBSCRIPTION_KEY]: id }, notifications: {} },
    })
    const end = AbortSignal.any([signal, this.#closing.signal])
    if (!end.aborted) await new Promise((resolve) => end.addEventListener('abort', resolve, { once: true }))
  }

  #toolRequest(method: string, params: Json, meta: Json, signal: AbortSignal): Json | Promise<Json> {
    if (method === 'tools/list') {
      // The list fits one page, so this server never gave out a cursor.
      if (params.cursor !== undefined) throw new ProtocolError(INVALID_PARAMS, 'Invalid params: unknown cursor')
      return { tools: this.#options.tools.map(({ call: _, ...definition }) => definition) }
    }
    if (method === 'tools/call') return this.#call(params, meta, signal)
    throw new ProtocolError(METHOD_NOT_FOUND, `Method not found: ${method}`)
  }

  async #call(params: Json, meta: Json, signal: AbortSignal): Promise<Json> {
    const { name, arguments: args = {} } = params
    const tool = this.#options.tools.find((candidate) => candidate.name === name)
    if (!tool) throw new ProtocolError(INVALID_PARAMS, `Unknown tool: ${String(name)}`)
    if (!isObject(args)) throw new ProtocolError(INVALID_PARAMS, 'Invalid params: arguments must be an object')
    try {
      const { text, structured } = await tool.call(args, { signal, progress: this.#progress(meta, signal) })
      return { content: [{ type: 'text', text }], structuredContent: structured, isError: false }
    } catch (error) {
      if (!(error instanceof ToolFailure)) throw error
      return { content: [{ type: 'text', text: error.message }], isError: true }
    }
  }

  #progress(meta: Json, signal: AbortSignal): ToolContext['progress'] {
    const { progressToken } = meta
    if (!isRequestId(progressToken)) return () => {}
    let last = -1
    return (progress, total, message) => {
      // The protocol wants every value to be larger than the one before.
      if (progress <= last || signal.aborted) return
      last = progress
      this.#options.send({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken, progress, total, message },
      })
    }
  }
}

function checkRequestMeta(meta: Json): void {
  const requested = meta[VERSION_KEY]
  if (typeof requested !== 'string') {
    throw new ProtocolError(INVALID_PARAMS, `Invalid params: _meta["${VERSION_KEY}"] must be a string`)
  }
  if (requested !== MODERN_VERSION) {
    throw new ProtocolError(UNSUPPORTED_VERSION, 'Unsupported protocol version', {
      supported: [MODERN_VERSION],
      requested,
    })
  }
  if (!isObject(meta[CAPABILITIES_KEY])) {
    throw new ProtocolError(INVALID_PARAMS, `Invalid params: _meta["${CAPABILITIES_KEY}"] is missing`)
  }
}
