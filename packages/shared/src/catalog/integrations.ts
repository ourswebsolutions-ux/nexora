import type { AiProvider, IntegrationKind } from '../schemas/integrations'
import { AI_MODELS, DEFAULT_MODEL } from './ai-models'

export type IntegrationCategory = 'commerce' | 'advertising' | 'messaging' | 'ai'

export interface CredentialField {
  key: string
  label: string
  /** secret: write-only, shown masked · text: plain identifier */
  type: 'secret' | 'text'
  required: boolean
  /** Shown only under "Advanced". */
  advanced: boolean
  placeholder?: string
  help?: string
}

export interface IntegrationDefinition {
  kind: IntegrationKind
  name: string
  category: IntegrationCategory
  /** One plain sentence for business owners. */
  summary: string
  /** How the owner connects: a credentials form, or a QR pairing flow (Baileys). */
  connect: 'credentials' | 'qr'
  fields: CredentialField[]
  /** Choice lists for non-secret settings (e.g. AI model). */
  settings?: { key: string; label: string; options: string[]; default: string; /** Other values are allowed too (models the provider lists). */ open?: boolean }[]
  /** Short, numbered steps shown in the connect dialog. Technical detail stays out of this list. */
  steps: string[]
  /** Plain note shown once when connecting (e.g. Baileys risk). */
  notice?: string
  /** Provider permissions NEXORA needs, with a plain label. The server reports which were granted. */
  permissions?: { scope: string; label: string; optional?: boolean }[]
}

const aiSettings = (provider: AiProvider): IntegrationDefinition['settings'] => {
  const options = AI_MODELS.filter((m) => m.provider === provider).map((m) => m.id)
  return [
    { key: 'model', label: 'Model for customer replies', options, default: DEFAULT_MODEL[provider], open: true },
    { key: 'analysisModel', label: 'Model for the assistant and reports', options, default: DEFAULT_MODEL[provider], open: true }
  ]
}

export const INTEGRATIONS: IntegrationDefinition[] = [
  {
    kind: 'shopify',
    name: 'Shopify',
    category: 'commerce',
    summary: 'Bring in your orders, products, customers and stock automatically.',
    connect: 'credentials',
    fields: [
      { key: 'storeDomain', label: 'Store address', type: 'text', required: true, advanced: false, placeholder: 'your-store.myshopify.com' },
      { key: 'clientId', label: 'Client ID', type: 'text', required: true, advanced: false, help: 'On your app’s Settings page in the Shopify Dev Dashboard.' },
      { key: 'clientSecret', label: 'Client secret', type: 'secret', required: true, advanced: false, help: 'Next to the client ID. Also used to check that store updates really come from Shopify.' },
      {
        key: 'accessToken',
        label: 'Admin API access token (older apps)',
        type: 'secret',
        required: false,
        advanced: true,
        placeholder: 'shpat_…',
        help: 'Only for a custom app made earlier in the Shopify admin. Leave empty for Dev Dashboard apps.'
      }
    ],
    // Checked against Shopify's documentation for API version 2026-10 (December 2026).
    steps: [
      'In the Shopify Dev Dashboard, create an app in the same organization as your store.',
      'In the app’s version, allow access to orders (read and write), products, inventory and customers. Release the version and install the app on your store.',
      'To see customer names, phone numbers and addresses, request protected customer data access in the app’s API access settings.',
      'Copy the client ID and client secret from the app’s Settings and paste them here with your store address.'
    ],
    permissions: [
      { scope: 'read_orders', label: 'See orders' },
      { scope: 'write_orders', label: 'Cancel orders and update addresses' },
      { scope: 'read_products', label: 'See products' },
      { scope: 'read_inventory', label: 'See stock levels and product costs' },
      { scope: 'read_customers', label: 'See customers' }
    ]
  },
  {
    kind: 'meta_ads',
    name: 'Meta Ads',
    category: 'advertising',
    summary: 'Create, monitor and improve Facebook and Instagram ads.',
    connect: 'credentials',
    fields: [
      { key: 'accessToken', label: 'Access token', type: 'secret', required: true, advanced: false, help: 'A system user token from Meta Business Settings. It never expires.' },
      { key: 'adAccountId', label: 'Ad account ID', type: 'text', required: false, advanced: false, placeholder: 'act_1234567890', help: 'Leave empty to choose from your ad accounts after connecting.' },
      { key: 'pageId', label: 'Facebook Page ID', type: 'text', required: false, advanced: false, help: 'The Page your ads are published from. You can choose it after connecting.' },
      { key: 'instagramAccountId', label: 'Instagram account ID', type: 'text', required: false, advanced: true },
      { key: 'appId', label: 'App ID', type: 'text', required: false, advanced: true, help: 'With the app secret, lets NEXORA check when the token expires.' },
      { key: 'appSecret', label: 'App secret', type: 'secret', required: false, advanced: true, help: 'Needed if your app requires app secret proof.' },
      { key: 'pixelId', label: 'Pixel ID', type: 'text', required: false, advanced: true, help: 'Needed for sales ads, unless Meta Conversions API is connected.' }
    ],
    // Checked against Meta's Marketing API v27.0 documentation (December 2026).
    steps: [
      'In Meta Business Settings, open Users → System users and add an admin system user.',
      'Assign it your ad account (Manage campaigns) and your Facebook Page.',
      'Choose “Generate new token”, pick your Meta app, set it to never expire, and tick ads_management, ads_read, business_management, pages_show_list and pages_read_engagement.',
      'Paste the token here. NEXORA lists your ad accounts and Pages so you can choose.'
    ],
    permissions: [
      { scope: 'ads_read', label: 'See campaigns and results' },
      { scope: 'ads_management', label: 'Create, pause and change campaigns' },
      { scope: 'business_management', label: 'See ad accounts in your business', optional: true },
      { scope: 'pages_show_list', label: 'List your Facebook Pages', optional: true },
      { scope: 'pages_read_engagement', label: 'Publish ads from your Page', optional: true }
    ]
  },
  {
    kind: 'meta_conversions',
    name: 'Meta Conversions API',
    category: 'advertising',
    // Only the pixel ID is used today (for sales ads). Sending purchases to Meta is not built yet:
    // the text must not promise it.
    summary: 'Your pixel for sales ads. Sending your Shopify sales to Meta isn’t part of NEXORA yet.',
    connect: 'credentials',
    fields: [
      { key: 'datasetId', label: 'Pixel / dataset ID', type: 'text', required: true, advanced: false },
      { key: 'accessToken', label: 'Access token', type: 'secret', required: true, advanced: false },
      { key: 'testEventCode', label: 'Test event code', type: 'text', required: false, advanced: true }
    ],
    steps: [
      'In Events Manager, open your pixel and copy its ID. NEXORA uses it when you create a sales ad.',
      'For the access token: choose Settings → Conversions API → Generate access token. It is stored securely for when NEXORA can send sales to Meta; nothing is sent yet.'
    ]
  },
  {
    kind: 'wa_baileys',
    name: 'WhatsApp (linked phone)',
    category: 'messaging',
    summary: 'Use your existing WhatsApp number by scanning a QR code, like WhatsApp Web.',
    connect: 'qr',
    fields: [],
    steps: ['On your phone, open WhatsApp → Settings → Linked devices.', 'Tap “Link a device” and scan the code shown here.'],
    notice:
      'This connects the same way WhatsApp Web does, and is not an official WhatsApp product. WhatsApp may restrict numbers that send unwanted or bulk messages, so use it for customers who ordered from you.'
  },
  {
    kind: 'wa_cloud',
    name: 'WhatsApp Business Platform',
    category: 'messaging',
    // Templates aren't sent yet (messaging.service skips with a reason): the text must not promise them.
    summary: 'The official WhatsApp API from Meta. NEXORA replies within 24 hours of the customer’s last message; sending approved templates isn’t part of NEXORA yet.',
    connect: 'credentials',
    fields: [
      { key: 'phoneNumberId', label: 'Phone number ID', type: 'text', required: true, advanced: false },
      { key: 'businessAccountId', label: 'WhatsApp Business account ID', type: 'text', required: true, advanced: false },
      { key: 'accessToken', label: 'Access token', type: 'secret', required: true, advanced: false },
      { key: 'appSecret', label: 'App secret', type: 'secret', required: true, advanced: false, help: 'Used to check that incoming messages really come from Meta.' }
    ],
    steps: [
      'In your Meta app, add the WhatsApp product and register your business number.',
      'Copy the phone number ID, the WhatsApp Business account ID, a permanent access token and the app secret (App settings → Basic), and paste them here.',
      'After connecting, copy the address and verify token NEXORA shows into WhatsApp → Configuration → Webhook, and subscribe to “messages”.'
    ],
    permissions: [
      { scope: 'whatsapp_business_messaging', label: 'Send and receive messages' },
      { scope: 'whatsapp_business_management', label: 'Read the number’s details', optional: true }
    ],
    notice: 'A number used here cannot be linked with a QR code at the same time. Use a different number for each WhatsApp connection.'
  },
  {
    kind: 'messenger',
    name: 'Facebook Messenger',
    category: 'messaging',
    summary: 'Answer messages sent to your Facebook Page.',
    connect: 'credentials',
    fields: [
      { key: 'pageId', label: 'Page ID', type: 'text', required: true, advanced: false },
      { key: 'pageAccessToken', label: 'Page access token', type: 'secret', required: true, advanced: false },
      { key: 'appSecret', label: 'App secret', type: 'secret', required: true, advanced: false, help: 'Used to check that incoming messages really come from Meta.' }
    ],
    steps: [
      'In your Meta app, add Messenger and connect your Page.',
      'Generate a Page access token with pages_messaging and pages_manage_metadata, and paste it here with the Page ID and the app secret.',
      'After connecting, copy the address and verify token NEXORA shows into Messenger → Webhooks, and subscribe to “messages” and “message_echoes”.'
    ]
  },
  {
    kind: 'instagram',
    name: 'Instagram Direct',
    category: 'messaging',
    summary: 'Answer Instagram direct messages from your professional account.',
    connect: 'credentials',
    fields: [
      { key: 'instagramAccountId', label: 'Instagram account ID', type: 'text', required: true, advanced: false },
      { key: 'accessToken', label: 'Access token', type: 'secret', required: true, advanced: false },
      { key: 'appSecret', label: 'App secret', type: 'secret', required: true, advanced: false, help: 'Use the Instagram app secret when the token comes from Instagram login. Checks that incoming messages really come from Meta.' }
    ],
    steps: [
      'Make sure your Instagram account is a professional account, and allow access to messages in the Instagram app’s settings.',
      'In your Meta app, add Instagram messaging, generate a token and paste it here with the account ID and app secret.',
      'After connecting, copy the address and verify token NEXORA shows into the Webhooks settings, and subscribe to “messages”.'
    ]
  },
  {
    kind: 'openai',
    name: 'OpenAI',
    category: 'ai',
    summary: 'Use OpenAI models for customer replies, your assistant, reports and ad writing.',
    connect: 'credentials',
    fields: [{ key: 'apiKey', label: 'API key', type: 'secret', required: true, advanced: false, placeholder: 'sk-…' }],
    settings: aiSettings('openai'),
    steps: ['Create an API key at platform.openai.com → API keys.', 'Paste it here. A ChatGPT Plus subscription is not an API key.']
  },
  {
    kind: 'gemini',
    name: 'Google Gemini',
    category: 'ai',
    summary: 'Use Google Gemini models for customer replies, your assistant, reports and ad writing.',
    connect: 'credentials',
    fields: [{ key: 'apiKey', label: 'API key', type: 'secret', required: true, advanced: false }],
    settings: aiSettings('gemini'),
    steps: ['Create an API key in Google AI Studio (aistudio.google.com → API keys).', 'Paste it here.'],
    notice: 'On Google’s free plan, Google may use what is sent to improve its products. For customer conversations, use a paid plan.'
  },
  {
    kind: 'claude',
    name: 'Anthropic Claude',
    category: 'ai',
    summary: 'Use Anthropic’s Claude models for customer replies, your assistant, reports and ad writing.',
    connect: 'credentials',
    fields: [{ key: 'apiKey', label: 'API key', type: 'secret', required: true, advanced: false, placeholder: 'sk-ant-…' }],
    settings: aiSettings('claude'),
    steps: ['Create an API key in the Claude Console (platform.claude.com → Settings → API keys) and add credit under Billing.', 'Paste it here. A Claude Pro or Max subscription is not an API key.']
  }
]

export const integrationDef = (kind: IntegrationKind): IntegrationDefinition => {
  const def = INTEGRATIONS.find((d) => d.kind === kind)
  if (!def) throw new Error(`Unknown integration ${kind}`)
  return def
}

export const CATEGORY_LABEL: Record<IntegrationCategory, string> = {
  commerce: 'Store',
  advertising: 'Advertising',
  messaging: 'Messaging',
  ai: 'AI providers'
}
