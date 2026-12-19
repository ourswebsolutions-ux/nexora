import { createHmac } from 'node:crypto'
import { META_API_VERSION } from '../../src/integrations/meta/meta.client'

interface FakeCampaign {
  id: string
  name: string
  objective: string
  status: string
  effective_status: string
  daily_budget?: string
  lifetime_budget?: string
  start_time?: string
  stop_time?: string
  adsets: { id: string; daily_budget?: string; effective_status: string }[]
}

/**
 * A SIMULATED Meta Graph API (Marketing API) for tests: the endpoints NEXORA calls, answered from
 * in-memory state with Meta's documented response and error shapes. Tests built on it check
 * NEXORA's own logic — they are not a substitute for live verification with a real ad account.
 */
export class FakeMeta {
  token = 'EAAfaketoken0123456789'
  appId = '1234567890123'
  appSecret = 'fake_app_secret_abcdef'
  /** Meta app setting "Require App Secret": calls without a valid appsecret_proof are refused. */
  requireProof = false
  expired = false
  /** Unix seconds; 0 = never expires (system user token). */
  expiresAt = 0
  tokenType = 'SYSTEM_USER'
  scopes = ['ads_management', 'ads_read', 'business_management', 'pages_show_list', 'pages_read_engagement']
  accounts = [{ id: 'act_111222333', account_id: '111222333', name: 'Lumen Ads', currency: 'USD', timezone_name: 'Europe/London', account_status: 1 }]
  pages = [{ id: '5550001', name: 'Lumen Home', instagram_business_account: { id: '1784000111', username: 'lumenhome' } }]
  campaigns = new Map<string, FakeCampaign>()
  insights: { campaign_id: string; date_start: string; spend: string; impressions: string; clicks: string; actions?: { action_type: string; value: string }[]; action_values?: { action_type: string; value: string }[] }[] = []
  /** Next write to this path fails with a Meta error. */
  failWrite: { path: RegExp; code: number; subcode?: number; message: string; userMsg?: string } | null = null
  /** Writes Meta "accepts" without applying (to test confirmation reads). */
  ignoreWrites = false
  /** Video status polls before "ready". */
  videoPolls = 1
  readonly calls: { method: string; path: string; params: Record<string, string> }[] = []
  readonly created: { kind: string; id: string; params: Record<string, string> }[] = []
  private seq = 900
  private videoPollsLeft = new Map<string, number>()

  addCampaign(c: Partial<FakeCampaign> & { id: string; name: string }): FakeCampaign {
    const full: FakeCampaign = { objective: 'OUTCOME_SALES', status: 'ACTIVE', effective_status: 'ACTIVE', adsets: [], ...c }
    this.campaigns.set(full.id, full)
    return full
  }

  readonly fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const u = new URL(url)
    if (u.host !== 'graph.facebook.com' || !u.pathname.startsWith(`/${META_API_VERSION}/`)) return graphError(400, 2635, 'Unsupported version')
    const path = u.pathname.slice(META_API_VERSION.length + 2)
    const method = (init.method ?? 'GET').toUpperCase()
    const params: Record<string, string> = Object.fromEntries(u.searchParams)
    if (typeof init.body === 'string') Object.assign(params, Object.fromEntries(new URLSearchParams(init.body)))
    else if (init.body instanceof FormData) for (const [k, v] of init.body) params[k] = typeof v === 'string' ? v : `<file ${(v as File).name} ${(v as File).size}>`
    this.calls.push({ method, path, params })

    const auth = new Headers(init.headers).get('authorization') ?? ''
    const bearer = auth.replace(/^Bearer /, '')
    if (path === 'debug_token') {
      if (bearer !== `${this.appId}|${this.appSecret}`) return graphError(400, 190, 'Invalid OAuth access token - Cannot parse access token')
      return json({ data: { app_id: this.appId, type: this.tokenType, is_valid: !this.expired, expires_at: this.expiresAt, scopes: this.scopes } })
    }
    if (bearer !== this.token) return graphError(400, 190, 'Invalid OAuth access token.')
    if (this.expired) return graphError(400, 190, 'Error validating access token: Session has expired', 463)
    const proof = createHmac('sha256', this.appSecret).update(this.token).digest('hex')
    if (this.requireProof && params.appsecret_proof !== proof) return graphError(400, 100, 'API calls from the server require an appsecret_proof argument')
    if (params.appsecret_proof && params.appsecret_proof !== proof) return graphError(400, 100, 'Invalid appsecret_proof provided in the API argument')

    return method === 'GET' ? this.get(path, params) : this.post(path, params)
  }

  private get(path: string, p: Record<string, string>): Response {
    if (path === 'me') return json({ id: '9990001', name: 'NEXORA System User' })
    if (path === 'me/permissions') return json({ data: this.scopes.map((permission) => ({ permission, status: 'granted' })) })
    if (path === 'me/adaccounts') return this.paged(this.accounts, p)
    if (path === 'me/accounts') {
      if (!this.scopes.includes('pages_show_list')) return graphError(403, 200, 'Requires pages_show_list permission')
      return this.paged(this.pages, p)
    }
    const acc = this.accounts.find((a) => a.id === path)
    if (acc) return json(acc)
    const page = this.pages.find((x) => x.id === path)
    if (page) return json({ id: page.id, name: page.name })
    const m = /^(act_\d+)\/(campaigns|insights)$/.exec(path)
    if (m) {
      if (!this.accounts.some((a) => a.id === m[1])) return graphError(400, 100, `Unsupported get request. Object with ID '${m[1]}' does not exist`, 33)
      if (m[2] === 'campaigns') return this.paged([...this.campaigns.values()].map(view), p)
      const range = JSON.parse(p.time_range ?? '{}') as { since?: string; until?: string }
      return this.paged(this.insights.filter((i) => (!range.since || i.date_start >= range.since) && (!range.until || i.date_start <= range.until)), p)
    }
    const c = this.campaigns.get(path)
    if (c) return json(view(c))
    const thumbs = /^(v\d+)\/thumbnails$/.exec(path)
    if (thumbs) return json({ data: [{ uri: `https://scontent.example/${thumbs[1]}.jpg`, is_preferred: true }] })
    if (/^v\d+$/.test(path)) {
      const left = this.videoPollsLeft.get(path) ?? 0
      this.videoPollsLeft.set(path, left - 1)
      return json({ id: path, status: { video_status: left > 0 ? 'processing' : 'ready' } })
    }
    return graphError(400, 100, `Unsupported get request. Object with ID '${path}' does not exist, cannot be loaded due to missing permissions`, 33)
  }

  private post(path: string, p: Record<string, string>): Response {
    if (!this.scopes.includes('ads_management')) return graphError(403, 200, 'Permissions error', undefined, 'The ads_management permission is required.')
    if (this.failWrite?.path.test(path)) {
      const f = this.failWrite
      this.failWrite = null
      return graphError(400, f.code, f.message, f.subcode, f.userMsg)
    }
    const m = /^(act_\d+)\/(campaigns|adsets|adcreatives|ads|adimages|advideos)$/.exec(path)
    if (m) {
      const kind = m[2]!
      if (kind === 'campaigns' && !p.special_ad_categories) return graphError(400, 100, 'Invalid parameter', 1885998, 'Special ad categories is required.')
      const id = `${kind === 'advideos' ? 'v' : ''}${++this.seq}`
      this.created.push({ kind, id, params: p })
      if (kind === 'campaigns') {
        this.addCampaign({ id, name: p.name!, objective: p.objective!, status: p.status!, effective_status: p.status!, daily_budget: p.daily_budget })
        return json({ id })
      }
      if (kind === 'adsets') {
        const c = this.campaigns.get(p.campaign_id!)
        c?.adsets.push({ id, effective_status: 'ACTIVE' })
        return json({ id })
      }
      if (kind === 'adimages') return json({ images: { bytes: { hash: `hash${id}`, url: `https://scontent.example/${id}.jpg` } } })
      if (kind === 'advideos') {
        this.videoPollsLeft.set(id, this.videoPolls)
        return json({ id })
      }
      return json({ id })
    }
    const c = this.campaigns.get(path)
    if (c) {
      if (this.ignoreWrites) return json({ success: true })
      if (p.status) {
        c.status = p.status
        c.effective_status = p.status === 'ACTIVE' ? (c.adsets.length && this.created.some((x) => x.kind === 'ads') ? 'PENDING_REVIEW' : 'ACTIVE') : p.status
        if (p.status === 'DELETED') this.campaigns.delete(path)
      }
      if (p.daily_budget) c.daily_budget = p.daily_budget
      if (p.name) c.name = p.name
      return json({ success: true })
    }
    return graphError(400, 100, `Unsupported post request. Object with ID '${path}' does not exist`, 33)
  }

  private paged<T>(rows: T[], p: Record<string, string>): Response {
    const limit = Number(p.limit ?? 25)
    const start = p.after ? Number(Buffer.from(p.after, 'base64').toString()) : 0
    const data = rows.slice(start, start + limit)
    const next = start + limit < rows.length ? Buffer.from(String(start + limit)).toString('base64') : null
    return json({ data, paging: { cursors: { before: 'MA==', after: next ?? 'end' }, ...(next ? { next: `https://graph.facebook.com/next?after=${next}` } : {}) } })
  }
}

function view(c: FakeCampaign) {
  const { adsets, ...rest } = c
  return { ...rest, adsets: { data: adsets } }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-business-use-case-usage': JSON.stringify({ '111222333': [{ type: 'ads_management', call_count: 3, total_cputime: 2, total_time: 2, estimated_time_to_regain_access: 0 }] }) } })
}

function graphError(status: number, code: number, message: string, subcode?: number, userMsg?: string): Response {
  return json({ error: { message, type: 'OAuthException', code, ...(subcode ? { error_subcode: subcode } : {}), ...(userMsg ? { error_user_title: 'Problem', error_user_msg: userMsg } : {}), fbtrace_id: 'AbCdEf' } }, status)
}
