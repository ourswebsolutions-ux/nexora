'use client'

import { Suspense, useState } from 'react'
import Link from 'next/link'
import { Clock, Plug } from 'lucide-react'
import { Button, PageHeader, Tabs, buttonClass } from '@nexora/ui'
import { Page } from '@/components/shell/AppShell'
import { BusinessHoursDialog } from '@/features/automations/BusinessHours'
import { Overview } from '@/features/automations/Overview'
import { RunHistory } from '@/features/automations/RunHistory'
import { Switches } from '@/features/automations/Switches'
import { Workflows } from '@/features/automations/Workflows'
import { useUrlState } from '@/lib/url-state'

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'switches', label: 'Automations' },
  { value: 'workflows', label: 'Workflows' },
  { value: 'history', label: 'History' }
] as const
type Tab = (typeof TABS)[number]['value']

function AutomationsView() {
  const url = useUrlState()
  const [hours, setHours] = useState(false)
  const tab: Tab = TABS.find((t) => t.value === url.get('tab'))?.value ?? 'overview'
  return (
    <Page>
      <PageHeader
        title="Automations"
        actions={
          <>
            <Button onClick={() => setHours(true)}>
              <Clock />
              Business hours
            </Button>
            <Link href="/settings/integrations/" className={buttonClass('secondary')}>
              <Plug />
              Integrations
            </Link>
          </>
        }
      />
      <Tabs className="mt-5" label="Section" value={tab} onChange={(v) => url.set({ tab: v === 'overview' ? null : v, status: null, key: null, page: null, group: null })} options={TABS} />
      <div className="mt-4">{tab === 'overview' ? <Overview /> : tab === 'switches' ? <Switches /> : tab === 'workflows' ? <Workflows /> : <RunHistory />}</div>
      <BusinessHoursDialog open={hours} onOpenChange={setHours} />
    </Page>
  )
}

export default function AutomationsPage() {
  return (
    <Suspense>
      <AutomationsView />
    </Suspense>
  )
}
