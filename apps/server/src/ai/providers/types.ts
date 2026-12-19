import type { AiProvider } from '@nexora/shared'
import { ProviderError, type FetchLike } from '../../integrations/provider-http'

/**
 * What NEXORA asks of any AI provider: answer one prompt as JSON that fits a schema, and list the
 * models a key can use. Everything else (which facts to send, limits, cost, fallback, checking the
 * answer) is provider-neutral and lives in AiService and the features. A new provider is one more
 * file like openai.ts plus an entry in the integration catalog and the price list.
 */
export interface AiAdapter {
  provider: AiProvider
  name: string
  generate(req: AiRequest): Promise<AiResult>
  /** Ids of the text models this key can use. Also how a key is checked: it costs nothing. */
  listModels(apiKey: string): Promise<string[]>
}

export interface AiRequest {
  apiKey: string
  model: string
  system: string
  prompt: string
  schemaName: string
  /** JSON Schema: every property required, no additional properties (every provider supports this subset). */
  schema: Record<string, unknown>
  /** Includes the tokens a model spends thinking. */
  maxOutputTokens: number
  /** Null for models NEXORA doesn't know: the provider's own default applies. */
  effort: string | null
}

export interface AiTokens {
  input: number
  output: number
  cached: number
}

export interface AiResult {
  text: string
  tokens: AiTokens
  /** Set when a different model than the one asked for answered (a provider's own fallback). */
  model?: string
}

export type AiErrorKind = 'auth' | 'permission' | 'rate_limited' | 'quota' | 'unavailable' | 'network' | 'model' | 'invalid' | 'refused' | 'too_long'

/** A failed AI request in plain language. `tokens`: what the provider still charged for, if it said. */
export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    readonly userMessage: string,
    readonly httpStatus: number | null = null,
    readonly tokens: AiTokens | null = null,
    /** For logs: never contains keys, prompts or answers. */
    readonly detail = ''
  ) {
    super(userMessage)
    this.name = 'AiError'
  }

  get retryable(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'unavailable' || this.kind === 'network'
  }
}

export type { FetchLike }

/** Turns a failed HTTP call into an AiError; `code` is the provider's own machine-readable reason. */
export function aiErrorFrom(e: unknown, name: string, code: string, message: string): AiError {
  if (!(e instanceof ProviderError)) return new AiError('unavailable', `${name} didn’t answer properly.`, null, null, String(e))
  const detail = `${e.detail} ${code}`.trim().slice(0, 200)
  const at = (kind: AiErrorKind, text: string) => new AiError(kind, text, e.httpStatus, null, detail)
  if (/quota|credit|billing|payment_required|spend_limit|usage_limit/i.test(code) || e.httpStatus === 402) return at('quota', `${name} says your account has no credit left or reached its own spending limit. Check billing at ${name}.`)
  if (e.kind === 'auth' || /api[_ ]?key/i.test(code) || (e.httpStatus === 400 && /api key/i.test(message))) return at('auth', `${name} didn’t accept the API key. Paste a new one in Integrations.`)
  if (/model_not_found|not_found/i.test(code) || e.kind === 'not_found') return at('model', `${name} doesn’t offer the chosen model to this key. Choose another model in AI settings.`)
  if (e.kind === 'permission') return at('permission', `${name} refused this key. It may lack permission, or ${name} may not be available in this server’s country.`)
  if (e.kind === 'rate_limited') return at('rate_limited', `${name} is limiting requests right now. Try again in a minute.`)
  if (e.kind === 'unavailable') return at('unavailable', `${name} isn’t responding right now. Try again in a minute.`)
  if (e.kind === 'network') return at('network', e.userMessage)
  return at('invalid', `${name} couldn’t handle this request with the chosen model. Try another model in AI settings.`)
}
