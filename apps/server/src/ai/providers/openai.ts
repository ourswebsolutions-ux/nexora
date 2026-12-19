import { errorBody, ProviderError, providerRequest, type FetchLike } from '../../integrations/provider-http'
import { AiError, aiErrorFrom, type AiAdapter, type AiRequest, type AiResult } from './types'

const BASE = 'https://api.openai.com/v1'
const NAME = 'OpenAI'

interface ResponseBody {
  status?: string
  incomplete_details?: { reason?: string } | null
  output?: { type: string; content?: { type: string; text?: string; refusal?: string }[] }[]
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }
}

/**
 * OpenAI Responses API with Structured Outputs (checked against developers.openai.com, December
 * 2026). `store: false`: OpenAI doesn't keep the conversation for later retrieval. Temperature is not
 * sent: current models don't use it.
 */
export class OpenAiAdapter implements AiAdapter {
  readonly provider = 'openai' as const
  readonly name = NAME
  constructor(private readonly fetchImpl?: FetchLike) {}

  private async call<T>(method: 'GET' | 'POST', path: string, apiKey: string, body?: unknown): Promise<T> {
    try {
      const res = await providerRequest<T>({ method, url: `${BASE}${path}`, headers: { authorization: `Bearer ${apiKey}` }, body, provider: NAME, timeoutMs: method === 'POST' ? 90_000 : 20_000, attempts: 2 }, this.fetchImpl)
      return res.data
    } catch (e) {
      const err = e instanceof ProviderError ? (errorBody(e) as { error?: { code?: string | null; type?: string; message?: string } } | null)?.error : undefined
      throw aiErrorFrom(e, NAME, `${err?.code ?? ''} ${err?.type ?? ''}`.trim(), err?.message ?? '')
    }
  }

  async generate(r: AiRequest): Promise<AiResult> {
    const data = await this.call<ResponseBody>('POST', '/responses', r.apiKey, {
      model: r.model,
      instructions: r.system,
      input: r.prompt,
      text: { format: { type: 'json_schema', name: r.schemaName, schema: r.schema, strict: true } },
      max_output_tokens: r.maxOutputTokens,
      store: false,
      ...(r.effort ? { reasoning: { effort: r.effort } } : {})
    })
    const tokens = { input: data.usage?.input_tokens ?? 0, output: data.usage?.output_tokens ?? 0, cached: data.usage?.input_tokens_details?.cached_tokens ?? 0 }
    const parts = (data.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? [])
    if (parts.some((p) => p.type === 'refusal')) throw new AiError('refused', `${NAME} declined to answer this.`, 200, tokens)
    if (data.status === 'incomplete') throw new AiError(data.incomplete_details?.reason === 'content_filter' ? 'refused' : 'too_long', data.incomplete_details?.reason === 'content_filter' ? `${NAME} declined to answer this.` : `${NAME}’s answer was cut off.`, 200, tokens)
    const text = parts.filter((p) => p.type === 'output_text').map((p) => p.text ?? '').join('')
    if (!text) throw new AiError('invalid', `${NAME} sent an empty answer.`, 200, tokens)
    return { text, tokens }
  }

  async listModels(apiKey: string): Promise<string[]> {
    const data = await this.call<{ data?: { id: string }[] }>('GET', '/models', apiKey)
    return (data.data ?? []).map((m) => m.id).filter((id) => /^gpt-\d/.test(id) && !/audio|image|realtime|transcribe|tts|search|live|codex|cyber|instruct|translate|-\d{4}-\d{2}-\d{2}$/.test(id))
  }
}
