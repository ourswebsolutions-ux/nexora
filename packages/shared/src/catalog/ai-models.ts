import type { AiProvider } from '../schemas/integrations'

/** US dollars per million tokens. `until`: the price applies through that day (UTC). */
export interface ModelPrice {
  input: number
  output: number
  cached: number
  until?: string
}

export interface AiModelDef {
  id: string
  provider: AiProvider
  label: string
  /** One plain sentence for the owner. */
  note: string
  tier: 'economy' | 'balanced' | 'strong'
  prices: ModelPrice[]
  /** How long the model thinks before answering, per kind of work. */
  effort: { reply: string; analysis: string }
}

/**
 * Models NEXORA recommends, with the providers' own list prices. The owner can also use any other
 * model their key has access to; NEXORA then shows its cost as unknown instead of guessing.
 *
 * Checked on PRICES_CHECKED_ON against developers.openai.com/api/docs/pricing and
 * ai.google.dev/gemini-api/docs/pricing (standard tier, prompts under 200K tokens). Claude prices
 * checked on 2026-12-15 against platform.claude.com/docs/en/about-claude/pricing (Claude API, global
 * routing; Claude Haiku 5.5 for prompts up to 100K tokens, which NEXORA's prompts stay well under).
 */
export const PRICES_CHECKED_ON = '2026-12-13'

export const AI_MODELS: AiModelDef[] = [
  { id: 'gpt-6-luna', provider: 'openai', label: 'GPT-6 Luna', note: 'Cheapest. Good for short, simple questions.', tier: 'economy', prices: [{ input: 0.1, output: 0.5, cached: 0.01 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'gpt-6.1-terra', provider: 'openai', label: 'GPT-6.1 Terra', note: 'Fast, with clear and natural writing. Recommended.', tier: 'balanced', prices: [{ input: 1, output: 5, cached: 0.05 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'gpt-6.2-sol', provider: 'openai', label: 'GPT-6.2 Sol', note: 'Stronger reasoning for analysis and reports.', tier: 'strong', prices: [{ input: 2, output: 10, cached: 0.1 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'gemini-3.5-flash-lite', provider: 'gemini', label: 'Gemini 3.5 Flash-Lite', note: 'Cheapest and fastest. Good for short, simple questions.', tier: 'economy', prices: [{ input: 0.3, output: 2.5, cached: 0.03 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'gemini-4-hydrogen', provider: 'gemini', label: 'Gemini 4 Hydrogen', note: 'Fast and careful with facts. Recommended.', tier: 'balanced', prices: [{ input: 1.5, output: 7.5, cached: 0.075 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'gemini-4-neon', provider: 'gemini', label: 'Gemini 4 Neon', note: 'Stronger reasoning for analysis and reports. Needs a paid Google plan.', tier: 'strong', prices: [{ input: 3, output: 15, cached: 0.15 }], effort: { reply: 'low', analysis: 'medium' } },
  {
    id: 'gemini-3.8-flash',
    provider: 'gemini',
    label: 'Gemini 3.8 Flash',
    note: 'Earlier model, half price until the end of 2026.',
    tier: 'balanced',
    prices: [
      { input: 0.75, output: 3.75, cached: 0.075, until: '2026-12-31' },
      { input: 1.5, output: 7.5, cached: 0.15 }
    ],
    effort: { reply: 'low', analysis: 'medium' }
  },
  { id: 'claude-haiku-5-5', provider: 'claude', label: 'Claude Haiku 5.5', note: 'Cheapest and fastest. Good for short, simple questions.', tier: 'economy', prices: [{ input: 0.1, output: 0.5, cached: 0.01 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'claude-sonnet-5-5', provider: 'claude', label: 'Claude Sonnet 5.5', note: 'Fast, with clear and natural writing.', tier: 'balanced', prices: [{ input: 2, output: 10, cached: 0.1 }], effort: { reply: 'low', analysis: 'medium' } },
  { id: 'claude-opus-5-5', provider: 'claude', label: 'Claude Opus 5.5', note: 'Strongest reasoning, for replies, analysis and reports. Recommended.', tier: 'strong', prices: [{ input: 4, output: 20, cached: 0.2 }], effort: { reply: 'low', analysis: 'medium' } }
]

export const DEFAULT_MODEL: Record<AiProvider, string> = { openai: 'gpt-6.1-terra', gemini: 'gemini-4-hydrogen', claude: 'claude-opus-5-5' }

export const aiModel = (id: string): AiModelDef | undefined => AI_MODELS.find((m) => m.id === id)

/** The price that applies on a day (YYYY-MM-DD), or null when NEXORA has none. */
export function modelPrice(id: string, day: string): ModelPrice | null {
  return aiModel(id)?.prices.find((p) => !p.until || day <= p.until) ?? null
}

/** Estimated cost in US dollars; null when the model's price is unknown. Output includes thinking tokens. */
export function estimateCost(id: string, tokens: { input: number; output: number; cached: number }, day: string): number | null {
  const p = modelPrice(id, day)
  if (!p) return null
  const cached = Math.min(tokens.cached, tokens.input)
  return ((tokens.input - cached) * p.input + cached * p.cached + tokens.output * p.output) / 1_000_000
}
