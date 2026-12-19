import { useId } from 'react'
import type { IntegrationKind } from '@nexora/shared'
import { cn } from '@nexora/ui'
import { BRAND_LOGOS, type BrandLogoName } from './brand-logos'

/** Which brand mark stands for each connection. Both WhatsApp connections are WhatsApp; both Meta ones are Meta. */
export const LOGO: Record<IntegrationKind, BrandLogoName> = {
  shopify: 'shopify',
  meta_ads: 'meta',
  meta_conversions: 'meta',
  wa_baileys: 'whatsapp',
  wa_cloud: 'whatsapp',
  messenger: 'messenger',
  instagram: 'instagram',
  openai: 'openai',
  gemini: 'gemini',
  claude: 'claude'
}

/** One kind per brand, in order: both WhatsApp connections show one WhatsApp logo. */
export const distinctBrands = (kinds: readonly IntegrationKind[]) => kinds.filter((k, i) => kinds.findIndex((o) => LOGO[o] === LOGO[k]) === i)

/** The service's own logo on a neutral tile. Decorative: the service's name is always written next to it. */
export function BrandLogo({ kind, className }: { kind: IntegrationKind; className?: string }) {
  const logo = BRAND_LOGOS[LOGO[kind]]
  // Gradient ids must be unique on the page and valid inside url(#…).
  const id = `logo${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return (
    <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-fg ring-1 ring-inset ring-line', className)} aria-hidden>
      <svg viewBox={logo.viewBox} fill="currentColor" className="size-5" focusable="false" dangerouslySetInnerHTML={{ __html: logo.body.replaceAll('{id}', id) }} />
    </span>
  )
}

/** Just the mark, no tile: for small inline use next to a channel's name. */
export function BrandMark({ kind, className }: { kind: IntegrationKind; className?: string }) {
  const logo = BRAND_LOGOS[LOGO[kind]]
  const id = `mark${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return <svg viewBox={logo.viewBox} fill="currentColor" className={cn('size-3.5 shrink-0', className)} aria-hidden focusable="false" dangerouslySetInnerHTML={{ __html: logo.body.replaceAll('{id}', id) }} />
}
