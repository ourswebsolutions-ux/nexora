import Anthropic from '@anthropic-ai/sdk'
import { AiError, type AiAdapter, type AiErrorKind, type AiRequest, type AiResult, type AiTokens, type FetchLike } from './types'

const NAME = 'Anthropic Claude'

/**
 * Models that may hand a declined request to another Claude model inside the same call
 * ("server-side fallback", Anthropic's recommended default for these models). Other Claude models
 * reject the parameter, so it is only sent for these.
 */
const SERVER_FALLBACK = new Set(['claude-opus-5-5', 'claude-sonnet-5-5'])

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max'] satisfies Effort[]

/**
 * Anthropic Messages API through Anthropic's official SDK, with structured outputs
 * (`output_config.format`) so the answer is JSON that fits the schema (checked against
 * platform.claude.com, December 2026). Thinking is left to the model (adaptive, on by default for
 * current models) and its depth is set with `effort`. Temperature is not sent: current models
 * reject it. Nothing is stored for later retrieval: the Messages API keeps no conversation state.
 */
export class ClaudeAdapter implements AiAdapter {
  readonly provider = 'claude' as const
  readonly name = NAME
  constructor(private readonly fetchImpl?: FetchLike) {}

  private client(apiKey: string, timeout: number): Anthropic {
    const f = this.fetchImpl
    return new Anthropic({
      apiKey,
      // Explicit, so a stray ANTHROPIC_BASE_URL in the server's environment can't redirect keys.
      baseURL: 'https://api.anthropic.com',
      timeout,
      // One more try on a rate limit, overload or dropped connection, like the other providers.
      maxRetries: 1,
      ...(f ? { fetch: (input: string | URL | Request, init?: RequestInit) => f(input instanceof Request ? input.url : String(input), init ?? {}) } : {})
    })
  }

  async generate(r: AiRequest): Promise<AiResult> {
    const effort = r.effort && EFFORTS.includes(r.effort) ? (r.effort as Effort) : null
    const fallback = SERVER_FALLBACK.has(r.model)
    let msg: Anthropic.Beta.BetaMessage
    try {
      msg = await this.client(r.apiKey, 90_000).beta.messages.create({
        model: r.model,
        max_tokens: r.maxOutputTokens,
        system: r.system,
        messages: [{ role: 'user', content: r.prompt }],
        output_config: { format: { type: 'json_schema', schema: r.schema }, ...(effort ? { effort } : {}) },
        // If Claude's safety checks decline, Anthropic retries on a suitable Claude model in the same call.
        ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {})
      })
    } catch (e) {
      throw claudeError(e)
    }
    const u = msg.usage
    // `input_tokens` counts only the uncached part; NEXORA's input total includes cached tokens.
    const cached = u.cache_read_input_tokens ?? 0
    const tokens: AiTokens = { input: u.input_tokens + cached + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, cached }
    if (msg.stop_reason === 'refusal') throw new AiError('refused', `${NAME} declined to answer this.`, 200, tokens, msg.stop_details?.category ?? '')
    if (msg.stop_reason === 'max_tokens' || msg.stop_reason === 'model_context_window_exceeded') throw new AiError('too_long', `${NAME}’s answer was cut off.`, 200, tokens)
    const text = msg.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
    if (!text) throw new AiError('invalid', `${NAME} sent an empty answer.`, 200, tokens)
    // After a fallback another model answered: its own price applies.
    return { text, tokens, ...(msg.model !== r.model ? { model: msg.model } : {}) }
  }

  async listModels(apiKey: string): Promise<string[]> {
    const ids: string[] = []
    try {
      for await (const m of this.client(apiKey, 20_000).models.list({ limit: 1000 })) ids.push(m.id)
    } catch (e) {
      throw claudeError(e)
    }
    return ids.filter((id) => /^claude-/.test(id))
  }
}

/** The SDK's typed errors in NEXORA's plain language (same wording as the other providers). */
export function claudeError(e: unknown): AiError {
  if (e instanceof AiError) return e
  if (!(e instanceof Anthropic.APIError)) return new AiError('unavailable', `${NAME} didn’t answer properly.`, null, null, String(e).slice(0, 200))
  const status = e.status ?? null
  // Request ids and Anthropic's error type only: never keys, prompts or answers.
  const detail = `${e.type ?? ''} ${e.requestID ?? ''}`.trim().slice(0, 200)
  const at = (kind: AiErrorKind, text: string) => new AiError(kind, text, status, null, detail)
  if (e instanceof Anthropic.APIConnectionTimeoutError) return at('network', `${NAME} took too long to answer. Try again in a minute.`)
  if (e instanceof Anthropic.APIConnectionError) return at('network', `NEXORA couldn’t reach ${NAME}. Check this server’s internet connection.`)
  if (e instanceof Anthropic.PaymentRequiredError || e.type === 'billing_error' || /credit balance|billing|spend limit/i.test(e.message)) return at('quota', `${NAME} says your account has no credit left or reached its own spending limit. Check billing at ${NAME}.`)
  if (e instanceof Anthropic.AuthenticationError) return at('auth', `${NAME} didn’t accept the API key. Paste a new one in Integrations.`)
  if (e instanceof Anthropic.PermissionDeniedError) return at('permission', `${NAME} refused this key. It may lack permission, or ${NAME} may not be available in this server’s country.`)
  if (e instanceof Anthropic.NotFoundError) return at('model', `${NAME} doesn’t offer the chosen model to this key. Choose another model in AI settings.`)
  if (e instanceof Anthropic.RateLimitError) return at('rate_limited', `${NAME} is limiting requests right now. Try again in a minute.`)
  if (e instanceof Anthropic.ContentTooLargeError) return at('too_long', `The request was too large for ${NAME}.`)
  if (e instanceof Anthropic.InternalServerError) return at('unavailable', `${NAME} isn’t responding right now. Try again in a minute.`)
  return at('invalid', `${NAME} couldn’t handle this request with the chosen model. Try another model in AI settings.`)
}
