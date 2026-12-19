import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Webhook signature checks. Each runs on the exact raw bytes received (never on re-serialised
 * JSON) and compares in constant time.
 */

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

/** Shopify: X-Shopify-Hmac-Sha256 = base64(HMAC-SHA256(raw body, app client secret)). */
export function verifyShopifyHmac(raw: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false
  const expected = createHmac('sha256', secret).update(raw).digest()
  let given: Buffer
  try {
    given = Buffer.from(header.trim(), 'base64')
  } catch {
    return false
  }
  return safeEqual(expected, given)
}

/** Meta (Messenger, Instagram, WhatsApp Cloud): X-Hub-Signature-256 = "sha256=" + hex(HMAC-SHA256(raw body, app secret)). */
export function verifyMetaSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !appSecret || !header.startsWith('sha256=')) return false
  const hex = header.slice(7).trim()
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false
  const expected = createHmac('sha256', appSecret).update(raw).digest()
  return safeEqual(expected, Buffer.from(hex, 'hex'))
}
