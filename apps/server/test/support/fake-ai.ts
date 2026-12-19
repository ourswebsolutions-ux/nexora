/**
 * SIMULATED OpenAI (Responses API), Google Gemini (Interactions API) and Anthropic Claude (Messages
 * API, reached through Anthropic's SDK) for tests: the addresses
 * NEXORA calls, with the documented request checks, answer shapes and error shapes. What "the AI"
 * says is scripted by the test. These tests check NEXORA's own logic (what is sent, what is
 * accepted, what is recorded); they say nothing about how good a real model's answers are.
 */
type Provider = 'openai' | 'gemini' | 'claude'
export interface AiCall {
  provider: Provider
  model: string
  system: string
  prompt: string
  schema: { properties?: Record<string, unknown> }
  key: string
  /** Claude only: the request's effort, beta flags and fallback setting. */
  claude?: { effort: string | null; betas: string[]; fallbacks: unknown }
}
type Answer = Record<string, unknown> | string

export class FakeAi {
  openaiKey = 'sk-fake-openai-key-0123456789abcd'
  geminiKey = 'AIza-fake-gemini-key-0123456789'
  claudeKey = 'sk-ant-fake-claude-key-0123456789'
  models = {
    openai: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.1-terra-audio', 'text-embedding-9'],
    gemini: ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-hydrogen-tts'],
    claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-4-8']
  }
  /** Claude: how the next answers end (e.g. 'refusal'), and which model answers (a server-side fallback). */
  claudeStop = 'end_turn'
  claudeServedBy: string | null = null
  tokens = { input: 1000, output: 200, cached: 0 }
  readonly calls: AiCall[] = []
  /** Answers given in order; after that, `reply`. */
  script: ((call: AiCall) => Answer)[] = []
  reply: (call: AiCall) => Answer = () => ({})
  /** Next calls to a provider that fail: an HTTP answer. */
  fail: { provider: Provider; status: number; body: unknown; times?: number }[] = []

  get last(): AiCall {
    return this.calls.at(-1)!
  }
  reset(): void {
    this.calls.length = 0
    this.script = []
    this.fail = []
    this.reply = () => ({})
    this.claudeStop = 'end_turn'
    this.claudeServedBy = null
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url)
    const h = new Headers(init.headers)
    const provider = u.host === 'api.openai.com' ? 'openai' : u.host === 'generativelanguage.googleapis.com' ? 'gemini' : u.host === 'api.anthropic.com' ? 'claude' : null
    if (!provider) throw new Error(`unexpected host ${u.host}`)
    const f = this.fail.find((x) => x.provider === provider)
    if (f) {
      f.times = (f.times ?? 1) - 1
      if (f.times <= 0) this.fail.splice(this.fail.indexOf(f), 1)
      return json(f.body, f.status)
    }
    return provider === 'openai' ? this.openai(u, init, h) : provider === 'claude' ? this.claude(u, init, h) : this.gemini(u, init, h)
  }

  private answer(call: AiCall): string {
    this.calls.push(call)
    const a = (this.script.shift() ?? this.reply)(call)
    return typeof a === 'string' ? a : JSON.stringify(a)
  }

  private openai(u: URL, init: RequestInit, h: Headers): Response {
    const key = (h.get('authorization') ?? '').replace(/^Bearer /, '')
    if (key !== this.openaiKey) return json({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }, 401)
    if (u.pathname === '/v1/models') return json({ data: this.models.openai.map((id) => ({ id })) })
    const b = JSON.parse(String(init.body))
    if (u.pathname !== '/v1/responses' || b.text?.format?.type !== 'json_schema' || b.text.format.strict !== true || b.store !== false) return json({ error: { message: 'bad request', type: 'invalid_request_error', code: null } }, 400)
    if (!this.models.openai.includes(b.model)) return json({ error: { message: `The model ${b.model} does not exist`, type: 'invalid_request_error', code: 'model_not_found' } }, 404)
    const text = this.answer({ provider: 'openai', model: b.model, system: b.instructions, prompt: b.input, schema: b.text.format.schema, key })
    return json({ status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: this.tokens.input, output_tokens: this.tokens.output, input_tokens_details: { cached_tokens: this.tokens.cached } } })
  }

  private gemini(u: URL, init: RequestInit, h: Headers): Response {
    const key = h.get('x-goog-api-key') ?? ''
    if (key !== this.geminiKey) return json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } }, 400)
    if (u.pathname === '/v1beta/models') return json({ models: this.models.gemini.map((id) => ({ name: `models/${id}` })) })
    const b = JSON.parse(String(init.body))
    if (u.pathname !== '/v1beta/interactions' || b.response_format?.mime_type !== 'application/json' || b.store !== false) return json({ error: { code: 400, message: 'bad request' } }, 400)
    const text = this.answer({ provider: 'gemini', model: b.model, system: b.system_instruction, prompt: b.input, schema: b.response_format.schema, key })
    return json({ status: 'completed', steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }], usage: { total_input_tokens: this.tokens.input, total_output_tokens: this.tokens.output - 50, total_thought_tokens: 50, total_cached_tokens: this.tokens.cached } })
  }

  private claude(u: URL, init: RequestInit, h: Headers): Response {
    // The SDK sends the key as a Bearer token; the API also takes it in x-api-key.
    const key = h.get('x-api-key') ?? (h.get('authorization') ?? '').replace(/^Bearer /, '')
    const error = (status: number, type: string, message: string) => json({ type: 'error', error: { type, message }, request_id: 'req_fake' }, status)
    if (key !== this.claudeKey) return error(401, 'authentication_error', 'invalid x-api-key')
    if (!h.get('anthropic-version')) return error(400, 'invalid_request_error', 'anthropic-version header is required')
    if (u.pathname === '/v1/models') {
      const data = this.models.claude.map((id) => ({ id, type: 'model', display_name: id, created_at: '2026-11-01T00:00:00Z' }))
      return json({ data, has_more: false, first_id: data[0]?.id ?? null, last_id: data.at(-1)?.id ?? null })
    }
    const b = JSON.parse(String(init.body))
    // Current models reject sampling settings and assistant prefill; structured outputs need a schema.
    if (u.pathname !== '/v1/messages' || b.output_config?.format?.type !== 'json_schema' || 'temperature' in b || 'thinking' in b || b.messages?.at(-1)?.role !== 'user') return error(400, 'invalid_request_error', 'bad request')
    if (!this.models.claude.includes(b.model)) return error(404, 'not_found_error', `model: ${b.model}`)
    const betas = (h.get('anthropic-beta') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    if (b.fallbacks !== undefined && !betas.includes('server-side-fallback-2026-07-01')) return error(400, 'invalid_request_error', 'fallbacks needs the beta header')
    const text = this.answer({ provider: 'claude', model: b.model, system: b.system, prompt: b.messages[0].content, schema: b.output_config.format.schema, key, claude: { effort: b.output_config.effort ?? null, betas, fallbacks: b.fallbacks } })
    const refused = this.claudeStop === 'refusal'
    return json({
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: this.claudeServedBy ?? b.model,
      content: [{ type: 'thinking', thinking: '', signature: 'sig' }, ...(refused ? [] : [{ type: 'text', text }])],
      stop_reason: this.claudeStop,
      stop_details: refused ? { type: 'refusal', category: 'cyber', explanation: null } : null,
      usage: { input_tokens: this.tokens.input - this.tokens.cached, output_tokens: this.tokens.output, cache_read_input_tokens: this.tokens.cached, cache_creation_input_tokens: 0 }
    })
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A complete answer in the shape customer support asks for. */
export const supportAnswer = (a: Partial<{ action: string; topic: string; reply: string; sources: string[]; search: string; reason: string }>) => ({ action: 'reply', topic: 'product', reply: '', sources: [], search: '', reason: '', ...a })
/** A complete answer in the shape the owner's assistant asks for. */
export const step = (a: Partial<{ action: string; lookups: { name: string; from: string; to: string; query: string }[]; answer: string; suggestions: string[] }>) => ({ action: 'answer', lookups: [], answer: '', suggestions: [], ...a })
/** The id a prompt gives to the record whose label contains `label`. */
export function factId(call: AiCall, label: string): string {
  const line = call.prompt.split('\n').find((l) => /^\[[A-Z]\d+\]/.test(l) && l.includes(label))
  if (!line) throw new Error(`no fact “${label}” in the prompt`)
  return /^\[([A-Z]\d+)\]/.exec(line)![1]!
}
