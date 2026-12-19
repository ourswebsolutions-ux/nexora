import { createHmac } from 'node:crypto'

/** A SIMULATED Graph API for messages: WhatsApp Cloud API, Messenger and Instagram Direct. */
export class FakeMetaMessaging {
  readonly sent: { path: string; to: string; text: string }[] = []
  readonly appSecret = 'fake_app_secret_abcdef'
  fail: { status: number; code: number; message: string }[] = []
  private n = 0

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url)
    const path = u.pathname.replace(/^\/v[\d.]+\//, '')
    const method = (init.method ?? 'GET').toUpperCase()
    const token = (new Headers(init.headers).get('authorization') ?? '').replace(/^Bearer /, '')
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
    if (!token.startsWith('EAA-fake-')) return json({ error: { code: 190, message: 'Invalid OAuth access token.' } }, 400)
    if (path.endsWith('/subscribed_apps')) return json({ success: true })
    if (path === 'me/permissions') return json({ data: ['whatsapp_business_messaging', 'pages_messaging', 'instagram_manage_messages'].map((permission) => ({ permission, status: 'granted' })) })
    if (method === 'GET') {
      if (path === '70001') return json({ id: '70001', display_phone_number: '+1 555-010-0001', verified_name: 'Lumen Home' })
      if (path === 'me') return json({ id: '80001', name: 'Lumen Page' })
      if (path === '90001') return json({ id: '90001', username: 'lumenhome' })
      return json({ id: path, first_name: 'Mia', last_name: 'Meta', name: 'Mia Meta', username: 'mia' })
    }
    if (path.endsWith('/messages')) {
      const f = this.fail.shift()
      if (f) return json({ error: { code: f.code, message: f.message } }, f.status)
      const b = JSON.parse(String(init.body))
      this.sent.push({ path, to: String(b.to ?? b.recipient?.id ?? b.recipient), text: String(b.text?.body ?? b.message?.text ?? b.interactive?.body?.text ?? '') })
      const id = `mid.${++this.n}`
      return json(path.startsWith('70001') ? { messages: [{ id }] } : { message_id: id, recipient_id: '1' })
    }
    return json({ error: { code: 100, message: `unexpected ${method} ${path}` } }, 400)
  }

  sign(body: string): string {
    return `sha256=${createHmac('sha256', this.appSecret).update(body).digest('hex')}`
  }
}

let seq = 0
const now = () => Date.now()
export const whatsappEvent = (from: string, text: string, name = 'Wanda') => ({ object: 'whatsapp_business_account', entry: [{ id: '60001', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '70001' }, contacts: [{ wa_id: from, profile: { name } }], messages: [{ id: `wamid.in.${++seq}`, from, timestamp: String(Math.floor(now() / 1000)), type: 'text', text: { body: text } }] } }] }] })
export const pageEvent = (from: string, text: string, kind: 'page' | 'instagram' = 'page') => {
  const id = kind === 'page' ? '80001' : '90001'
  return { object: kind, entry: [{ id, time: now(), messaging: [{ sender: { id: from }, recipient: { id }, timestamp: now(), message: { mid: `m_in_${++seq}`, text } }] }] }
}
