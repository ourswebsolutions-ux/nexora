'use client'

import { Check, Monitor, Moon, Sun } from 'lucide-react'
import type { Accent, Preferences } from '@nexora/shared'
import { Segmented, cn } from '@nexora/ui'
import { SettingsSection } from '@/components/SettingsSection'
import { useAppearance } from '@/lib/appearance'

/** Swatches show each accent's light-theme value; the dark theme uses its own lighter step. */
const ACCENTS: { id: Accent; label: string; color: string }[] = [
  { id: 'indigo', label: 'Indigo', color: '#4f46e5' },
  { id: 'blue', label: 'Blue', color: '#2563eb' },
  { id: 'violet', label: 'Violet', color: '#7c3aed' },
  { id: 'emerald', label: 'Emerald', color: '#047857' },
  { id: 'amber', label: 'Amber', color: '#b45309' },
  { id: 'rose', label: 'Rose', color: '#e11d48' },
  { id: 'graphite', label: 'Graphite', color: '#27272a' }
]

function ThemeCard({ value, current, onSelect, icon, label }: { value: Preferences['theme']; current: Preferences['theme']; onSelect: () => void; icon: React.ReactNode; label: string }) {
  const active = value === current
  const preview = (dark: boolean) => (
    <div className={cn('flex h-full gap-1.5 p-2', dark ? 'bg-[#0d0e10]' : 'bg-[#f7f7f5]')}>
      <div className={cn('w-1/4 rounded', dark ? 'bg-[#18191d]' : 'bg-[#efeeeb]')} />
      <div className={cn('flex-1 space-y-1.5 rounded p-1.5', dark ? 'bg-[#141518]' : 'bg-white')}>
        <div className="h-1.5 w-1/2 rounded-full bg-accent" />
        <div className={cn('h-1.5 w-3/4 rounded-full', dark ? 'bg-[#2a2b31]' : 'bg-[#e8e7e4]')} />
        <div className={cn('h-1.5 w-2/3 rounded-full', dark ? 'bg-[#2a2b31]' : 'bg-[#e8e7e4]')} />
      </div>
    </div>
  )
  return (
    <button type="button" role="radio" aria-checked={active} onClick={onSelect} className="group text-left">
      <div className={cn('h-24 overflow-hidden rounded-lg border-2 transition-colors', active ? 'border-accent' : 'border-line group-hover:border-line-strong')}>
        {value === 'system' ? (
          <div className="grid h-full grid-cols-2">
            {preview(false)}
            {preview(true)}
          </div>
        ) : (
          preview(value === 'dark')
        )}
      </div>
      <span className="mt-2 flex items-center gap-1.5 text-[13px] font-medium">
        {icon}
        {label}
        {active ? <Check className="ml-auto size-4 text-accent" /> : null}
      </span>
    </button>
  )
}

export default function AppearancePage() {
  const { prefs, setPrefs } = useAppearance()
  return (
    <div>
      <SettingsSection title="Theme" description="Applies to every screen, on the web and in the desktop app.">
        <div role="radiogroup" aria-label="Theme" className="grid max-w-xl grid-cols-3 gap-3">
          <ThemeCard value="light" current={prefs.theme} onSelect={() => setPrefs({ theme: 'light' })} icon={<Sun className="size-4 text-fg-subtle" />} label="Light" />
          <ThemeCard value="dark" current={prefs.theme} onSelect={() => setPrefs({ theme: 'dark' })} icon={<Moon className="size-4 text-fg-subtle" />} label="Dark" />
          <ThemeCard value="system" current={prefs.theme} onSelect={() => setPrefs({ theme: 'system' })} icon={<Monitor className="size-4 text-fg-subtle" />} label="System" />
        </div>
      </SettingsSection>
      <SettingsSection title="Accent colour" description="Used for buttons, links and highlights. Charts keep their own fixed colours so they stay readable.">
        <div role="radiogroup" aria-label="Accent colour" className="flex flex-wrap gap-2.5">
          {ACCENTS.map((a) => {
            const active = prefs.accent === a.id
            return (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={a.label}
                title={a.label}
                onClick={() => setPrefs({ accent: a.id })}
                className={cn('grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-canvas transition-shadow', active ? 'ring-2 ring-fg' : 'hover:ring-2 hover:ring-line-strong')}
                style={{ background: a.color }}
              >
                {active ? <Check className="size-4 text-white" strokeWidth={3} /> : null}
              </button>
            )
          })}
        </div>
      </SettingsSection>
      <SettingsSection title="Density" description="Compact fits more rows in tables.">
        <Segmented
          label="Density"
          value={prefs.density}
          onChange={(density) => setPrefs({ density })}
          options={[
            { value: 'comfortable', label: 'Comfortable' },
            { value: 'compact', label: 'Compact' }
          ]}
        />
      </SettingsSection>
      <SettingsSection title="Sidebar" description="Collapse it to icons for more room.">
        <Segmented
          label="Sidebar"
          value={prefs.sidebar}
          onChange={(sidebar) => setPrefs({ sidebar })}
          options={[
            { value: 'expanded', label: 'Expanded' },
            { value: 'collapsed', label: 'Icons only' }
          ]}
        />
      </SettingsSection>
      <SettingsSection title="Dashboard" description="The period the dashboard opens with.">
        <Segmented
          label="Default dashboard period"
          value={prefs.dashboardRange}
          onChange={(dashboardRange) => setPrefs({ dashboardRange })}
          options={[
            { value: '7d', label: '7 days' },
            { value: '30d', label: '30 days' },
            { value: '90d', label: '90 days' }
          ]}
        />
      </SettingsSection>
      <p className="text-xs text-fg-subtle">Changes apply instantly and are saved to your account.</p>
    </div>
  )
}
