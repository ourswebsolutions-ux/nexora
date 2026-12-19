import { estimateCost, modelPrice } from '@nexora/shared'
import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { redact, unsupportedLinks, unsupportedNumbers } from '../src/ai/grounding'
import { ClaudeAdapter } from '../src/ai/providers/claude'
import { GeminiAdapter } from '../src/ai/providers/gemini'
import { OpenAiAdapter } from '../src/ai/providers/openai'
import type { AiRequest } from '../src/ai/providers/types'
import { parseAnswer, providerSchema } from '../src/ai/schema'
import { hasWord, problemWith } from '../src/ai/support.service'
import { FakeAi } from './support/fake-ai'

const req = (o: Partial<AiRequest>): AiRequest => ({ apiKey: '', model: '', system: 'S', prompt: 'P', schemaName: 'x', schema: { type: 'object', properties: {}, required: [], additionalProperties: false }, maxOutputTokens: 500, effort: 'low', ...o })

describe('AI providers (SIMULATED OpenAI and Gemini)', () => {
  test('both give the same result shape; Gemini’s thinking counts as output', async () => {
    const ai = new FakeAi()
    ai.reply = () => ({ ok: true })
    const o = await new OpenAiAdapter(ai.fetch).generate(req({ apiKey: ai.openaiKey, model: 'gpt-6.1-terra' }))
    const g = await new GeminiAdapter(ai.fetch).generate(req({ apiKey: ai.geminiKey, model: 'gemini-4-hydrogen' }))
    expect(o).toEqual({ text: '{"ok":true}', tokens: { input: 1000, output: 200, cached: 0 } })
    expect(g).toEqual(o)
    expect(ai.calls.map((c) => [c.provider, c.system, c.prompt])).toEqual([['openai', 'S', 'P'], ['gemini', 'S', 'P']])
  })

  test('only text models are offered', async () => {
    const ai = new FakeAi()
    expect(await new OpenAiAdapter(ai.fetch).listModels(ai.openaiKey)).toEqual(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol'])
    expect(await new GeminiAdapter(ai.fetch).listModels(ai.geminiKey)).toEqual(['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-4-neon'])
  })

  test.each([
    ['openai', 401, { error: { code: 'invalid_api_key', message: 'Incorrect API key' } }, 'auth', false],
    ['openai', 429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }, 'quota', false],
    ['openai', 429, { error: { code: 'rate_limit_exceeded', message: 'Slow down' } }, 'rate_limited', true],
    ['openai', 404, { error: { code: 'model_not_found', message: 'No such model' } }, 'model', false],
    ['openai', 503, { error: { message: 'Overloaded' } }, 'unavailable', true],
    ['gemini', 400, { error: { code: 400, message: 'API key not valid.', details: [{ reason: 'API_KEY_INVALID' }] } }, 'auth', false],
    ['gemini', 503, { error: { code: 503, status: 'UNAVAILABLE', message: 'high demand' } }, 'unavailable', true]
  ] as const)('%s %i becomes a plain-language problem', async (provider, status, body, kind, retryable) => {
    const ai = new FakeAi()
    ai.fail = [{ provider, status, body, times: 5 }]
    const a = provider === 'openai' ? new OpenAiAdapter(ai.fetch) : new GeminiAdapter(ai.fetch)
    const e = await a.generate(req({ apiKey: provider === 'openai' ? ai.openaiKey : ai.geminiKey, model: 'gpt-6.1-terra' })).catch((x) => x)
    expect(e).toMatchObject({ name: 'AiError', kind, retryable })
    expect(e.userMessage).not.toMatch(/\{|code|http/i)
  })

  test('schemas are sent in the subset both accept; answers are still checked in full', () => {
    const S = z.object({ a: z.string().max(5), b: z.array(z.object({ c: z.enum(['x', 'y']) })) })
    expect(providerSchema(S)).toEqual({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'array', items: { type: 'object', properties: { c: { type: 'string', enum: ['x', 'y'] } }, required: ['c'], additionalProperties: false } } }, required: ['a', 'b'], additionalProperties: false })
    expect(parseAnswer(S, '```json\n{"a":"ok","b":[{"c":"x"}]}\n```')).toEqual({ a: 'ok', b: [{ c: 'x' }] })
    expect(parseAnswer(S, '{"a":"too long","b":[]}')).toBeNull()
    expect(parseAnswer(S, 'Sure! Here you go')).toBeNull()
  })

  test('cost estimates use the price of the day; unknown models have no cost, not zero', () => {
    expect(estimateCost('gpt-6.1-terra', { input: 1_000_000, output: 100_000, cached: 500_000 }, '2026-12-14')).toBeCloseTo(0.5 + 0.025 + 0.5)
    expect(modelPrice('gemini-3.8-flash', '2026-12-31')!.input).toBe(0.75)
    expect(modelPrice('gemini-3.8-flash', '2027-01-01')!.input).toBe(1.5)
    expect(estimateCost('gpt-99', { input: 1, output: 1, cached: 0 }, '2026-12-14')).toBeNull()
  })
})

describe('Claude provider (SIMULATED Anthropic Messages API)', () => {
  const claude = (ai: FakeAi) => new ClaudeAdapter(ai.fetch)

  test('same result shape as the others; cached tokens are part of the input total', async () => {
    const ai = new FakeAi()
    ai.tokens = { input: 1000, output: 200, cached: 300 }
    ai.reply = () => ({ ok: true })
    const r = await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-sonnet-5-5', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false } }))
    expect(r).toEqual({ text: '{"ok":true}', tokens: { input: 1000, output: 200, cached: 300 } })
    expect(ai.last).toMatchObject({ provider: 'claude', model: 'claude-sonnet-5-5', system: 'S', prompt: 'P', schema: { properties: { ok: { type: 'boolean' } } }, claude: { effort: 'low' } })
  })

  test('server-side fallback only for the models that accept it; unknown effort is left out', async () => {
    const ai = new FakeAi()
    await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-opus-5-5' }))
    await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-haiku-5-5', effort: null }))
    await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-opus-4-8', effort: 'minimal' }))
    expect(ai.calls.map((c) => c.claude)).toEqual([
      { effort: 'low', betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
      { effort: null, betas: [], fallbacks: undefined },
      { effort: null, betas: [], fallbacks: undefined }
    ])
  })

  test('when another model answered after a fallback, the result says which', async () => {
    const ai = new FakeAi()
    ai.claudeServedBy = 'claude-opus-4-8'
    const r = await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-opus-5-5' }))
    expect(r.model).toBe('claude-opus-4-8')
  })

  test.each([
    ['refusal', 'refused'],
    ['max_tokens', 'too_long'],
    ['model_context_window_exceeded', 'too_long']
  ] as const)('stop reason %s becomes %s, with the tokens still charged', async (stop, kind) => {
    const ai = new FakeAi()
    ai.claudeStop = stop
    const e = await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-opus-5-5' })).catch((x) => x)
    expect(e).toMatchObject({ name: 'AiError', kind, tokens: { input: 1000, output: 200, cached: 0 } })
  })

  test('only Claude models are offered', async () => {
    const ai = new FakeAi()
    expect(await claude(ai).listModels(ai.claudeKey)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-4-8'])
    await expect(claude(ai).listModels('sk-ant-wrong')).rejects.toMatchObject({ kind: 'auth' })
  })

  test.each([
    [401, 'authentication_error', 'invalid x-api-key', 'auth', false],
    [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', 'quota', false],
    [402, 'billing_error', 'Payment required', 'quota', false],
    [403, 'permission_error', 'Not allowed', 'permission', false],
    [404, 'not_found_error', 'model: claude-x', 'model', false],
    [429, 'rate_limit_error', 'Slow down', 'rate_limited', true],
    [529, 'overloaded_error', 'Overloaded', 'unavailable', true],
    [413, 'request_too_large', 'Too large', 'too_long', false]
  ] as const)('HTTP %i (%s) becomes a plain-language problem', async (status, type, message, kind, retryable) => {
    const ai = new FakeAi()
    ai.fail = [{ provider: 'claude', status, body: { type: 'error', error: { type, message }, request_id: 'req_1' }, times: 5 }]
    const e = await claude(ai).generate(req({ apiKey: ai.claudeKey, model: 'claude-opus-5-5' })).catch((x) => x)
    expect(e).toMatchObject({ name: 'AiError', kind, retryable })
    expect(e.userMessage).not.toMatch(/\{|error|http|req_/i)
  })

  test('prices: Opus 5.5 cache reads are 5% of input; Haiku 5.5 is the cheapest', () => {
    expect(estimateCost('claude-opus-5-5', { input: 1_000_000, output: 100_000, cached: 500_000 }, '2026-12-15')).toBeCloseTo(2 + 0.1 + 2)
    expect(estimateCost('claude-haiku-5-5', { input: 1_000_000, output: 1_000_000, cached: 0 }, '2026-12-15')).toBeCloseTo(0.6)
  })
})

describe('checking what the AI wrote', () => {
  const facts = 'Price $1,234.50, 12 in stock, order #1042 placed 2026-12-01. https://lumen.example/returns'
  test('figures must come from the records, in any usual notation', () => {
    expect(unsupportedNumbers('It costs 1.234,50 and 12 are left.', facts)).toEqual([])
    expect(unsupportedNumbers('It costs $1,235', facts)).toEqual([])
    expect(unsupportedNumbers('It costs $1,199.', facts)).toEqual(['1,199'])
    expect(unsupportedNumbers('Expect $12,000 and 1,199 orders', facts)).toEqual(['12,000', '1,199'])
    expect(unsupportedNumbers('١٢ قطعة', facts)).toEqual([])
    expect(unsupportedNumbers('1. First\n2. Second', facts)).toEqual([])
  })
  test('links must come from the records', () => {
    expect(unsupportedLinks('See lumen: https://www.lumen.example/returns.', facts)).toEqual([])
    expect(unsupportedLinks('See https://evil.example', facts)).toEqual(['https://evil.example'])
  })
  test('card numbers and codes are removed before anything is sent', () => {
    expect(redact('my card 4111 1111 1111 1111 cvv 123, order 1042')).toBe('my card [card number removed] cvv [removed] order 1042')
    expect(redact('tracking 1234567890123456')).toContain('1234567890123456')
  })
  test('a support answer without a source, or with another figure, is refused', () => {
    const f = [{ id: 'P1', label: 'Lamp', text: 'Price $45.00, in stock' }]
    const a = { action: 'reply' as const, topic: 'product' as const, reply: 'The lamp costs $45.00.', sources: ['P1'] }
    expect(problemWith(a, f, f, ['how much?'], 500)).toBeNull()
    expect(problemWith(a, [], f, ['how much?'], 500)).toMatch(/source/)
    expect(problemWith({ ...a, reply: 'The lamp costs $39.' }, f, f, ['how much?'], 500)).toMatch(/39/)
    // Repeating a price the customer claims would confirm it.
    expect(problemWith({ ...a, reply: 'Yes, it is $20.' }, f, f, ['is it $20?'], 500)).toMatch(/20/)
  })
  test('escalation words match whole words in any script', () => {
    expect(hasWord('I want a REFUND!', 'refund')).toBe(true)
    expect(hasWord('Is it refundable?', 'refund')).toBe(false)
    expect(hasWord('أريد محامي الآن', 'محامي')).toBe(true)
  })
})
