import { errorBody, ProviderError, providerRequest, type FetchLike } from '../../integrations/provider-http'
import { AiError, aiErrorFrom, type AiAdapter, type AiRequest, type AiResult } from './types'

const BASE = 'https://generativelanguage.googleapis.com/v1beta'
const NAME = 'Google Gemini'

interface Interaction {
  status?: string
  steps?: { type: string; content?: { type: string; text?: string }[] | string }[]
  usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number; total_cached_tokens?: number }
}

/**
 * Gemini Interactions API, Google's recommended interface since June 2026 (checked against
 * ai.google.dev, December 2026). `store: false`: Google would otherwise keep interactions for up to
 * 55 days. The key travels in a header, never in the address. Temperature is not sent: Gemini 3.6 and
 * later ignore it.
 */
export class GeminiAdapter implements AiAdapter {
  readonly provider = 'gemini' as const
  readonly name = NAME
  constructor(private readonly fetchImpl?: FetchLike) {}

  private async call<T>(method: 'GET' | 'POST', path: string, apiKey: string, body?: unknown): Promise<T> {
    try {
      const res = await providerRequest<T>({ method, url: `${BASE}${path}`, headers: { 'x-goog-api-key': apiKey, 'api-revision': '2026-05-20' }, body, provider: NAME, timeoutMs: method === 'POST' ? 90_000 : 20_000, attempts: 2 }, this.fetchImpl)
      return res.data
    } catch (e) {
      // Newer errors use a text code; older ones a number plus "status" and reasons in "details".
      const err = e instanceof ProviderError ? (errorBody(e) as { error?: { code?: string | number; status?: string; message?: string; details?: { reason?: string }[] } } | null)?.error : undefined
      const code = [typeof err?.code === 'string' ? err.code : '', ...(err?.details ?? []).map((d) => d.reason ?? '')].join(' ').trim()
      throw aiErrorFrom(e, NAME, code, err?.message ?? '')
    }
  }

  async generate(r: AiRequest): Promise<AiResult> {
    const data = await this.call<Interaction>('POST', '/interactions', r.apiKey, {
      model: r.model,
      system_instruction: r.system,
      input: r.prompt,
      response_format: { type: 'text', mime_type: 'application/json', schema: r.schema },
      generation_config: { max_output_tokens: r.maxOutputTokens, ...(r.effort ? { thinking_level: r.effort } : {}) },
      store: false
    })
    const u = data.usage ?? {}
    // Thinking tokens are billed as output.
    const tokens = { input: u.total_input_tokens ?? 0, output: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0), cached: u.total_cached_tokens ?? 0 }
    const text = (data.steps ?? [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => (typeof s.content === 'string' ? [s.content] : (s.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '')))
      .join('')
    if (data.status === 'incomplete') throw new AiError('too_long', `${NAME}’s answer was cut off.`, 200, tokens)
    if (data.status && data.status !== 'completed') throw new AiError('refused', `${NAME} didn’t complete the answer.`, 200, tokens, data.status)
    if (!text) throw new AiError('refused', `${NAME} declined to answer this.`, 200, tokens)
    return { text, tokens }
  }

  async listModels(apiKey: string): Promise<string[]> {
    const data = await this.call<{ models?: { name: string }[] }>('GET', '/models?pageSize=1000', apiKey)
    return (data.models ?? []).map((m) => m.name.replace(/^models\//, '')).filter((id) => /^gemini-\d/.test(id) && !/image|tts|live|audio|embedding|robotics|computer|transcribe|translate|omni|vision/.test(id))
  }
}
