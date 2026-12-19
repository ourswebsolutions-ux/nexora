'use client'

import { AUTOMATIONS, integrationDef, type WhatsAppProvider } from '@nexora/shared'
import { Panel, PanelHeader, Select, Skeleton, Switch } from '@nexora/ui'
import { useApi, useApiMutation } from '@/lib/api/hooks'
import { useConnected } from '@/components/common'

const WA_AUTOMATIONS = AUTOMATIONS.filter((a) => a.config.some((f) => f.type === 'whatsapp_provider'))

/** Default sender, backup sending, and the per-automation "Send with" choice (stored on each automation). */
export function WhatsAppRouting() {
  const connected = useConnected()
  const routing = useApi('whatsapp.routing', {})
  const automations = useApi('automations.list', {})
  const update = useApiMutation('whatsapp.updateRouting', { invalidates: ['whatsapp.routing'], success: 'WhatsApp settings saved' })
  const setProvider = useApiMutation('automations.updateConfig', { invalidates: ['automations.list'], success: 'Saved' })
  const providers = (['wa_baileys', 'wa_cloud'] as const).filter((k) => connected.has(k))
  if (!providers.length) return null
  if (!routing.data || !automations.data) return <Skeleton className="h-40 rounded-xl" />
  const r = routing.data
  const both = providers.length === 2

  return (
    <Panel>
      <PanelHeader title="WhatsApp sending" description="Which connection sends your messages." />
      <div className="grid grid-cols-1 gap-4 border-t border-line p-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium">Default connection</span>
          <Select value={r.defaultProvider ?? ''} onChange={(e) => update.mutate({ ...r, defaultProvider: (e.target.value || null) as WhatsAppProvider | null })}>
            {providers.map((p) => (
              <option key={p} value={p}>
                {integrationDef(p).name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex items-center justify-between gap-4 self-end rounded-lg border border-line px-3 py-2">
          <span>
            <span className="block text-[13px] font-medium">Use the other one as backup</span>
            <span className="block text-xs text-fg-muted">{both ? 'If a message can’t be sent, try the other connection.' : 'Needs both connections, each with its own number.'}</span>
          </span>
          <Switch checked={r.fallbackEnabled} disabled={!both} onCheckedChange={(v) => update.mutate({ ...r, fallbackEnabled: v })} label="Use the other connection as backup" />
        </label>
      </div>
      {both ? (
        <div className="border-t border-line">
          <p className="px-4 pb-1 pt-3 text-xs font-medium text-fg-muted">Per automation</p>
          <ul className="divide-y divide-line">
            {WA_AUTOMATIONS.map((a) => {
              const st = automations.data.find((s) => s.key === a.key)
              const value = String(st?.config.provider ?? 'default')
              return (
                <li key={a.key} className="flex items-center justify-between gap-4 px-4 py-2.5">
                  <span className="min-w-0 truncate text-[13px]">{a.title}</span>
                  <Select value={value} onChange={(e) => setProvider.mutate({ key: a.key, config: { provider: e.target.value } })} className="w-56 shrink-0" aria-label={`Send “${a.title}” with`}>
                    <option value="default">Default ({r.defaultProvider ? integrationDef(r.defaultProvider).name : 'none'})</option>
                    {providers.map((p) => (
                      <option key={p} value={p}>
                        {integrationDef(p).name}
                      </option>
                    ))}
                  </Select>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}
    </Panel>
  )
}
