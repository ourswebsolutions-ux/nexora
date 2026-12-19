/** Lists for selects. Kept short and common; the server accepts any ISO value. */

export const CURRENCIES: [string, string][] = [
  ['USD', 'US dollar'],
  ['EUR', 'Euro'],
  ['GBP', 'British pound'],
  ['AED', 'UAE dirham'],
  ['SAR', 'Saudi riyal'],
  ['PKR', 'Pakistani rupee'],
  ['INR', 'Indian rupee'],
  ['TRY', 'Turkish lira'],
  ['CAD', 'Canadian dollar'],
  ['AUD', 'Australian dollar'],
  ['MAD', 'Moroccan dirham'],
  ['EGP', 'Egyptian pound'],
  ['BRL', 'Brazilian real'],
  ['MXN', 'Mexican peso']
]

export const COUNTRIES: [string, string][] = [
  ['US', 'United States'],
  ['GB', 'United Kingdom'],
  ['AE', 'United Arab Emirates'],
  ['SA', 'Saudi Arabia'],
  ['PK', 'Pakistan'],
  ['IN', 'India'],
  ['DE', 'Germany'],
  ['FR', 'France'],
  ['ES', 'Spain'],
  ['IT', 'Italy'],
  ['NL', 'Netherlands'],
  ['TR', 'Türkiye'],
  ['CA', 'Canada'],
  ['AU', 'Australia'],
  ['MA', 'Morocco'],
  ['EG', 'Egypt'],
  ['BR', 'Brazil'],
  ['MX', 'Mexico']
]

export const LANGUAGES: [string, string][] = [
  ['en', 'English'],
  ['ar', 'Arabic'],
  ['ur', 'Urdu'],
  ['hi', 'Hindi'],
  ['fr', 'French'],
  ['es', 'Spanish'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['tr', 'Turkish'],
  ['nl', 'Dutch']
]

export function timezones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC']
  } catch {
    return ['UTC']
  }
}

export function guessTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
