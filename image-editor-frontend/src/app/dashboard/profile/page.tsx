'use client'

import React from 'react'
import { useRouter } from 'next/navigation'
import {
  Check,
  Eye,
  EyeOff,
  Globe,
  Link as LinkIcon,
  Loader2,
  Save,
  Sparkles,
} from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { supabase } from '@/lib/supabaseClient'

export default function DashboardProfilePage() {
  const router = useRouter()
  const { user, loading: authLoading, isAnonymous } = useAuth()

  // Creator identity
  const [displayName, setDisplayName] = React.useState('')
  const [bio, setBio] = React.useState('')
  const [avatarUrl, setAvatarUrl] = React.useState('')
  const [links, setLinks] = React.useState<string[]>(['', '', ''])

  // Creator settings
  const [profileVisible, setProfileVisible] = React.useState(true)
  const [showAttributionName, setShowAttributionName] = React.useState(true)

  // UI state
  const [hydrated, setHydrated] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [saveError, setSaveError] = React.useState<string | null>(null)
  const [saved, setSaved] = React.useState(false)

  // Redirect anonymous users
  React.useEffect(() => {
    if (!authLoading && isAnonymous) {
      router.replace('/auth?next=/dashboard/profile')
    }
  }, [authLoading, isAnonymous, router])

  // Hydrate form from Supabase user metadata once
  React.useEffect(() => {
    if (!user || hydrated) return
    const meta = (user as any).user_metadata || {}
    setDisplayName(meta.display_name || meta.full_name || meta.name || '')
    setBio(meta.creator_bio || '')
    setAvatarUrl(meta.avatar_url || meta.picture || '')
    const savedLinks: string[] = Array.isArray(meta.creator_links) ? meta.creator_links : []
    setLinks([...savedLinks, '', '', ''].slice(0, 3))
    setProfileVisible(meta.creator_profile_visible !== false)
    setShowAttributionName(meta.creator_attribution_name_visible !== false)
    setHydrated(true)
  }, [user, hydrated])

  const handleSave = async () => {
    setSaving(true)
    setSaveError(null)
    setSaved(false)
    try {
      const cleanLinks = links.map((l) => l.trim()).filter(Boolean)
      const { error } = await supabase.auth.updateUser({
        data: {
          display_name: displayName.trim() || null,
          creator_bio: bio.trim() || null,
          avatar_url: avatarUrl.trim() || null,
          creator_links: cleanLinks,
          creator_profile_visible: profileVisible,
          creator_attribution_name_visible: showAttributionName,
        },
      })
      if (error) throw new Error(error.message)
      setSaved(true)
      setTimeout(() => setSaved(false), 3000)
    } catch (e: any) {
      setSaveError(e?.message || 'Failed to save profile.')
    } finally {
      setSaving(false)
    }
  }

  const updateLink = (index: number, value: string) => {
    setLinks((prev) => {
      const next = [...prev]
      next[index] = value
      return next
    })
  }

  const email = user?.email || ''
  const plan = (
    ((user as any)?.user_metadata?.plan ||
      (user as any)?.app_metadata?.plan ||
      'free') as string
  )
    .trim()
    .toLowerCase()
  const previewName = displayName.trim() || email.split('@')[0] || 'Creator'
  const initials = previewName.slice(0, 2).toUpperCase()

  const sectionStyle: React.CSSProperties = {
    // background:
    //   'color-mix(in srgb, var(--editor-bg-secondary) 88%, transparent)',
    border: '1px solid var(--editor-border)',
    backdropFilter: 'blur(18px)',
  }

  const inputStyle: React.CSSProperties = {
    background: 'var(--editor-bg-tertiary)',
    border: '1px solid var(--editor-border)',
    color: 'var(--editor-text-primary)',
  }

  if (authLoading || (!hydrated && !isAnonymous && user)) {
    return (
      <div
        className="flex items-center gap-2 py-6 text-sm"
        style={{ color: 'var(--editor-text-muted)' }}
      >
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading profile…
      </div>
    )
  }

  return (
    <div className="py-2 sm:py-4">
      <div className="w-full max-w-2xl">
        {/* Page header */}
        <div className="mb-8 sm:mb-10">
          <h1
            className="text-2xl sm:text-3xl font-semibold tracking-tight mb-1.5"
            style={{ color: 'var(--editor-text-primary)' }}
          >
            Profile
          </h1>
          <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
            Manage your creator identity and how you appear on Discover.
          </p>
        </div>

        <div className="space-y-6">
          {/* ── Account summary ── */}
          <section className="rounded-2xl p-5 sm:p-6" style={sectionStyle}>
            <div className="flex items-center gap-4">
              {/* Avatar */}
              <div
                className="relative h-16 w-16 rounded-2xl flex items-center justify-center shrink-0 overflow-hidden text-lg font-semibold select-none"
                style={{
                  background:
                    'color-mix(in srgb, var(--editor-accent) 14%, var(--editor-bg-tertiary))',
                  border:
                    '1px solid color-mix(in srgb, var(--editor-accent) 22%, var(--editor-border))',
                  color: 'var(--editor-accent)',
                }}
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={displayName || 'Avatar'}
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      ;(e.target as HTMLImageElement).style.display = 'none'
                    }}
                  />
                ) : (
                  initials
                )}
              </div>

              {/* Info */}
              <div className="min-w-0 flex-1">
                <div
                  className="text-base font-semibold truncate"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  {displayName || email || 'Creator'}
                </div>
                <div
                  className="text-sm mt-0.5 truncate"
                  style={{ color: 'var(--editor-text-muted)' }}
                >
                  {email}
                </div>
                <div
                  className="mt-2 inline-flex items-center gap-1.5 text-xs px-2 py-0.5 rounded-full"
                  style={{
                    background:
                      plan === 'pro'
                        ? 'color-mix(in srgb, var(--editor-accent) 14%, var(--editor-bg-elevated))'
                        : 'var(--editor-bg-tertiary)',
                    color:
                      plan === 'pro'
                        ? 'var(--editor-accent)'
                        : 'var(--editor-text-muted)',
                    border: `1px solid ${
                      plan === 'pro'
                        ? 'color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))'
                        : 'var(--editor-border)'
                    }`,
                  }}
                >
                  <Sparkles className="h-3 w-3" />
                  {plan === 'pro' ? 'Pro creator' : 'Creator'}
                </div>
              </div>
            </div>
          </section>

          {/* ── Creator identity form ── */}
          <section className="rounded-2xl p-5 sm:p-6" style={sectionStyle}>
            <h2
              className="text-base font-semibold mb-1"
              style={{ color: 'var(--editor-text-primary)' }}
            >
              Creator identity
            </h2>
            <p
              className="text-xs mb-5"
              style={{ color: 'var(--editor-text-muted)' }}
            >
              This is how you appear on Discover when others view your published
              workflows.
            </p>

            <div className="space-y-5">
              {/* Display name */}
              <div>
                <label
                  className="block text-xs font-medium mb-1.5"
                  style={{ color: 'var(--editor-text-secondary)' }}
                >
                  Display name
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={60}
                  placeholder="Your creator name"
                  className="w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1"
                  style={inputStyle}
                />
              </div>

              {/* Bio */}
              <div>
                <label
                  className="block text-xs font-medium mb-1.5"
                  style={{ color: 'var(--editor-text-secondary)' }}
                >
                  Bio{' '}
                  <span style={{ color: 'var(--editor-text-muted)' }}>
                    (optional)
                  </span>
                </label>
                <textarea
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  maxLength={280}
                  rows={3}
                  placeholder="Tell others what kind of workflows you create…"
                  className="w-full rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1 resize-none"
                  style={inputStyle}
                />
                <div
                  className="text-right text-[11px] mt-1"
                  style={{ color: 'var(--editor-text-muted)' }}
                >
                  {bio.length} / 280
                </div>
              </div>

              {/* Avatar URL */}
              <div>
                <label
                  className="block text-xs font-medium mb-1.5"
                  style={{ color: 'var(--editor-text-secondary)' }}
                >
                  Avatar URL{' '}
                  <span style={{ color: 'var(--editor-text-muted)' }}>
                    (optional)
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="url"
                    value={avatarUrl}
                    onChange={(e) => setAvatarUrl(e.target.value)}
                    placeholder="https://…"
                    className="flex-1 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1"
                    style={inputStyle}
                  />
                  {avatarUrl && (
                    <div
                      className="h-9 w-9 rounded-lg overflow-hidden shrink-0"
                      style={{ border: '1px solid var(--editor-border)' }}
                    >
                      <img
                        src={avatarUrl}
                        alt="Preview"
                        className="w-full h-full object-cover"
                        onError={(e) => {
                          ;(
                            e.target as HTMLImageElement
                          ).style.opacity = '0.15'
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Links */}
              <div>
                <label
                  className="block text-xs font-medium mb-1.5"
                  style={{ color: 'var(--editor-text-secondary)' }}
                >
                  Links{' '}
                  <span style={{ color: 'var(--editor-text-muted)' }}>
                    (optional)
                  </span>
                </label>
                <div className="space-y-2">
                  {links.map((link, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <LinkIcon
                        className="h-3.5 w-3.5 shrink-0"
                        style={{ color: 'var(--editor-text-muted)' }}
                      />
                      <input
                        type="url"
                        value={link}
                        onChange={(e) => updateLink(i, e.target.value)}
                        placeholder={
                          i === 0
                            ? 'https://… (e.g. Twitter, portfolio)'
                            : 'https://…'
                        }
                        className="flex-1 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-1"
                        style={inputStyle}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* ── Creator settings ── */}
          <section className="rounded-2xl p-5 sm:p-6" style={sectionStyle}>
            <h2
              className="text-base font-semibold mb-1"
              style={{ color: 'var(--editor-text-primary)' }}
            >
              Creator settings
            </h2>
            <p
              className="text-xs mb-5"
              style={{ color: 'var(--editor-text-muted)' }}
            >
              Control how your creator account interacts with Discover and
              template attribution.
            </p>

            <div className="space-y-5">
              {/* Public profile visibility */}
              <div className="flex items-start justify-between gap-6">
                <div>
                  <div
                    className="text-sm font-medium"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    Public profile
                  </div>
                  <div
                    className="text-xs mt-0.5 leading-relaxed"
                    style={{ color: 'var(--editor-text-muted)' }}
                  >
                    Allow others to see your creator name and published
                    workflows on Discover.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setProfileVisible((v) => !v)}
                  className="shrink-0 mt-0.5 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors duration-150"
                  style={{
                    background: profileVisible
                      ? 'color-mix(in srgb, var(--editor-accent) 12%, var(--editor-bg-elevated))'
                      : 'var(--editor-bg-tertiary)',
                    color: profileVisible
                      ? 'var(--editor-accent)'
                      : 'var(--editor-text-muted)',
                    border: `1px solid ${
                      profileVisible
                        ? 'color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))'
                        : 'var(--editor-border)'
                    }`,
                  }}
                >
                  {profileVisible ? (
                    <Eye className="h-3.5 w-3.5" />
                  ) : (
                    <EyeOff className="h-3.5 w-3.5" />
                  )}
                  {profileVisible ? 'Visible' : 'Hidden'}
                </button>
              </div>

              <div
                className="border-t"
                style={{ borderColor: 'var(--editor-border)' }}
              />

              {/* Attribution name */}
              <div className="flex items-start justify-between gap-6">
                <div>
                  <div
                    className="text-sm font-medium"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    Show name on templates
                  </div>
                  <div
                    className="text-xs mt-0.5 leading-relaxed"
                    style={{ color: 'var(--editor-text-muted)' }}
                  >
                    Show &ldquo;By{' '}
                    {displayName.trim() || 'you'}&rdquo; when others discover or
                    recreate your published workflows.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAttributionName((v) => !v)}
                  className="shrink-0 mt-0.5 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg transition-colors duration-150"
                  style={{
                    background: showAttributionName
                      ? 'color-mix(in srgb, var(--editor-accent) 12%, var(--editor-bg-elevated))'
                      : 'var(--editor-bg-tertiary)',
                    color: showAttributionName
                      ? 'var(--editor-accent)'
                      : 'var(--editor-text-muted)',
                    border: `1px solid ${
                      showAttributionName
                        ? 'color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))'
                        : 'var(--editor-border)'
                    }`,
                  }}
                >
                  <Globe className="h-3.5 w-3.5" />
                  {showAttributionName ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          </section>

          {/* ── Discover preview ── */}
          <section className="rounded-2xl p-5 sm:p-6" style={sectionStyle}>
            <h2
              className="text-base font-semibold mb-1"
              style={{ color: 'var(--editor-text-primary)' }}
            >
              Discover preview
            </h2>
            <p
              className="text-xs mb-4"
              style={{ color: 'var(--editor-text-muted)' }}
            >
              How your name and bio appear when others find your published
              workflows.
            </p>

            <div
              className="rounded-xl p-4 flex items-center gap-3"
              style={{
                background: 'var(--editor-bg-tertiary)',
                border: '1px solid var(--editor-border)',
              }}
            >
              {/* Mini avatar */}
              <div
                className="h-10 w-10 rounded-xl flex items-center justify-center shrink-0 overflow-hidden text-sm font-semibold select-none"
                style={{
                  background:
                    'color-mix(in srgb, var(--editor-accent) 14%, var(--editor-bg-elevated))',
                  border:
                    '1px solid color-mix(in srgb, var(--editor-accent) 20%, var(--editor-border))',
                  color: 'var(--editor-accent)',
                }}
              >
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt=""
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      ;(e.target as HTMLImageElement).style.display = 'none'
                    }}
                  />
                ) : (
                  initials
                )}
              </div>

              <div className="min-w-0 flex-1">
                <div
                  className="text-sm font-medium truncate"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  {showAttributionName ? `By ${previewName}` : previewName}
                </div>
                {bio.trim() && (
                  <div
                    className="text-xs mt-0.5 line-clamp-2"
                    style={{ color: 'var(--editor-text-muted)' }}
                  >
                    {bio.trim()}
                  </div>
                )}
                <div
                  className="text-[11px] mt-1"
                  style={{
                    color: profileVisible
                      ? 'var(--editor-success)'
                      : 'var(--editor-text-muted)',
                  }}
                >
                  {profileVisible ? 'Visible on Discover' : 'Not visible on Discover'}
                </div>
              </div>
            </div>
          </section>

          {/* ── Save ── */}
          <div className="pb-4">
            {saveError && (
              <div
                className="mb-3 text-sm"
                style={{ color: 'var(--editor-error)' }}
              >
                {saveError}
              </div>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 disabled:opacity-60"
              style={{
                background: saved
                  ? 'color-mix(in srgb, var(--editor-success) 12%, var(--editor-bg-elevated))'
                  : 'var(--editor-accent-subtle)',
                color: saved ? 'var(--editor-success)' : 'var(--editor-accent)',
                border: `1px solid ${
                  saved
                    ? 'color-mix(in srgb, var(--editor-success) 24%, var(--editor-border))'
                    : 'color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))'
                }`,
              }}
            >
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : saved ? (
                <Check className="h-4 w-4" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              {saving ? 'Saving…' : saved ? 'Saved' : 'Save profile'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
