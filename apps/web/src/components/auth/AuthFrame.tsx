'use client'

import { FlaskConical } from 'lucide-react'
import { DATA_SOURCE, USING_SAMPLE_DATA } from '@/lib/api/client'
import { Logo } from '@/components/shell/Sidebar'

export function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-10 sm:py-16">
      <Logo />
      <div className="mt-10 w-full max-w-[400px]">{children}</div>
      {USING_SAMPLE_DATA ? (
        <p className="mt-8 flex max-w-[400px] items-center gap-2 rounded-lg border border-dashed border-warning/40 bg-warning-soft px-3 py-2 text-xs text-warning">
          <FlaskConical className="size-3.5 shrink-0" aria-hidden />
          {DATA_SOURCE === 'mock'
            ? 'Development build with sample data. The account you create here is stored only in this browser.'
            : 'Development build. Your account is stored on your NEXORA server; screens for features that aren’t built yet show labelled sample data.'}
        </p>
      ) : null}
    </div>
  )
}
