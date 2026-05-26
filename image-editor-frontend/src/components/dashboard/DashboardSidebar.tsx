'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BarChart3, Coins, FolderOpen, Home, UserCircle, WalletCards } from 'lucide-react'

const NAV_ITEMS = [
  {
    href: '/dashboard',
    label: 'Workflows',
    description: 'Manage and open your saved workflows',
    icon: FolderOpen,
    match: (pathname: string) => pathname === '/dashboard',
  },
  {
    href: '/dashboard/earn',
    label: 'Earn',
    description: 'Track creator earnings and workflow performance',
    icon: WalletCards,
    match: (pathname: string) => pathname === '/dashboard/earn',
  },
  {
    href: '/dashboard/analytics',
    label: 'Analytics',
    description: 'Review workflow activity, runs, and credit usage',
    icon: BarChart3,
    match: (pathname: string) => pathname === '/dashboard/analytics',
  },
  {
    href: '/dashboard/profile',
    label: 'Profile',
    description: 'Manage your creator identity and account settings',
    icon: UserCircle,
    match: (pathname: string) => pathname === '/dashboard/profile',
  },
  {
    href: '/dashboard/buy-credits',
    label: 'Buy credits',
    description: 'Top up your balance and manage credit packs',
    icon: Coins,
    match: (pathname: string) => pathname === '/dashboard/buy-credits',
  },
] as const

export default function DashboardSidebar() {
  const pathname = usePathname()

  return (
    <aside className="w-full lg:w-[272px] xl:w-[280px] lg:shrink-0">
      <div
        className="lg:sticky lg:top-24 rounded-2xl p-3 sm:p-4"
        style={{
          background: 'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)',
          border: '1px solid var(--editor-border)',
          backdropFilter: 'blur(18px)',
          boxShadow: '0 16px 50px rgba(0, 0, 0, 0.18)',
        }}
      >
        <div className="px-2 py-2 mb-2">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.22em]" style={{ color: 'var(--editor-text-muted)' }}>
            <Home className="h-3.5 w-3.5" />
            Creator Dashboard
          </div>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--editor-text-secondary)' }}>
            Navigate your workflows, earnings, analytics, and credits from one place.
          </p>
        </div>

        <nav className="space-y-1.5">
          {NAV_ITEMS.map((item) => {
            const active = item.match(pathname)
            const Icon = item.icon
            return (
              <Link
                key={item.href}
                href={item.href}
                className="group block rounded-xl px-3 py-3 transition-all duration-200"
                style={{
                  background: active
                    ? 'color-mix(in srgb, var(--editor-accent) 10%, var(--editor-bg-tertiary))'
                    : 'transparent',
                  border: active
                    ? '1px solid color-mix(in srgb, var(--editor-accent) 28%, var(--editor-border))'
                    : '1px solid transparent',
                }}
              >
                <div className="flex items-start gap-3">
                  <div
                    className="mt-0.5 flex h-9 w-9 items-center justify-center rounded-xl"
                    style={{
                      background: active
                        ? 'color-mix(in srgb, var(--editor-accent) 12%, var(--editor-bg-elevated))'
                        : 'color-mix(in srgb, var(--editor-bg-tertiary) 92%, transparent)',
                      border: active
                        ? '1px solid color-mix(in srgb, var(--editor-accent) 22%, var(--editor-border))'
                        : '1px solid var(--editor-border)',
                      color: active ? 'var(--editor-text-primary)' : 'var(--editor-text-secondary)',
                    }}
                  >
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium" style={{ color: active ? 'var(--editor-text-primary)' : 'var(--editor-text-secondary)' }}>
                      {item.label}
                    </div>
                    <div className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                      {item.description}
                    </div>
                  </div>
                </div>
              </Link>
            )
          })}
        </nav>
      </div>
    </aside>
  )
}
