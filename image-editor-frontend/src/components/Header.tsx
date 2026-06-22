'use client'

import React, { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { FiRefreshCw, FiGrid, FiZap, FiMenu, FiX, FiUser, FiLogIn, FiLogOut, FiSun, FiMoon, FiChevronDown, FiMail } from 'react-icons/fi'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthProvider'
import { useTheme } from 'next-themes'
import { MANUAL_TOOL_PRESETS, createWorkflowFromManualTool, type ManualToolKind } from '@/services/workflowActions'

interface HeaderProps {
  onReset?: () => void
  centerContent?: React.ReactNode
}

const PENDING_MANUAL_TOOL_KIND_KEY = 'pending_manual_tool_kind'
const PUBLIC_FEEDBACK_EMAIL = 'founder@midflow.ai'

const Header: React.FC<HeaderProps> = ({ onReset, centerContent }) => {
  const pathname = usePathname();
  const isEditor = pathname === '/editor';
  const isHome = pathname === '/';
  const isWorkflowDetail = (() => {
    const parts = (pathname || '').split('/').filter(Boolean);
    return parts.length === 2 && parts[0] === 'workflows' && parts[1] !== 'new';
  })();
  const { user, signOut, loading, isAnonymous } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const toolsMenuRef = useRef<HTMLDivElement | null>(null);
  const [isCreatingToolWorkflow, setIsCreatingToolWorkflow] = useState(false);
  const [themeMounted, setThemeMounted] = useState(false);
  const currentTheme = themeMounted ? resolvedTheme : undefined;

  useEffect(() => {
    setThemeMounted(true);
  }, []);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
      if (toolsMenuRef.current && !toolsMenuRef.current.contains(event.target as Node)) {
        setToolsMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  const handleCreateToolWorkflow = async (kind: ManualToolKind) => {
    if (isCreatingToolWorkflow || loading) return;
    setToolsMenuOpen(false);
    setMobileToolsOpen(false);
    setMobileMenuOpen(false);
    setAccountMenuOpen(false);

    if (!user || isAnonymous) {
      try {
        window.localStorage.setItem(PENDING_MANUAL_TOOL_KIND_KEY, kind);
      } catch {}
      const next = encodeURIComponent(pathname || '/');
      router.push(`/auth?next=${next}`);
      return;
    }

    setIsCreatingToolWorkflow(true);
    try {
      const saved = await createWorkflowFromManualTool(kind);
      router.push(`/workflows/${saved.id}`);
    } catch (error) {
      const msg = (error as Error)?.message || 'Failed to create workflow from tool.';
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        try {
          window.localStorage.setItem(PENDING_MANUAL_TOOL_KIND_KEY, kind);
        } catch {}
        const next = encodeURIComponent(pathname || '/');
        router.push(`/auth?next=${next}`);
      } else {
        alert(msg);
      }
    } finally {
      setIsCreatingToolWorkflow(false);
    }
  };

  const handleSendFeedback = () => {
    if (typeof window === 'undefined') return;

    const pageUrl = window.location.href;
    const pagePath = pathname || '/';
    const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : 'Unavailable';
    const signedInAs = !loading && user && !isAnonymous ? (user.email || 'Unknown') : 'Not signed in';
    const subject = `MidFlow feedback — ${pagePath}`;
    const body = [
      'Hi MidFlow team,',
      '',
      'I would like to report feedback.',
      '',
      `Page: ${pageUrl}`,
      `Signed in as: ${signedInAs}`,
      `Browser: ${userAgent}`,
      '',
      'What I was trying to do:',
      '',
      'What happened instead:',
      '',
      'Any extra context or screenshots:',
      '',
    ].join('\n');

    setAccountMenuOpen(false);
    setMobileMenuOpen(false);
    window.location.href = `mailto:${PUBLIC_FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };
  
  return (
    <>
    <header 
      className={`w-full py-3 px-4 sm:px-6 transition-all duration-300 ${
        isHome ? 'bg-transparent fixed top-0 left-0 right-0 z-50' : 'backdrop-blur-2xl relative z-50'
      }`}
      style={!isHome ? {
        background: 'color-mix(in srgb, var(--editor-bg-primary) 85%, transparent)',
        borderBottom: '1px solid var(--editor-border)',
      } : undefined}
    >
      <div className="flex w-full items-center justify-between md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,44rem)_minmax(0,1fr)] md:gap-4">
      <div className="flex min-w-0 items-center">
        <Link href="/" className="flex items-center gap-2">
          <span className="sr-only">MidFlow</span>
          <div 
            className="h-8 w-8 rounded-lg flex items-center justify-center"
            style={{ background: 'var(--editor-gradient-start)' }}
          >
            <FiZap className="h-4 w-4 text-white" />
          </div>
          <span 
            className="text-lg font-semibold"
            style={{ color: 'var(--editor-text-primary)' }}
          >
            MidFlow
          </span>
        </Link>
      </div>

      <div className="hidden min-w-0 items-center justify-center md:flex">
        <div className="w-full max-w-xl">
          {centerContent}
        </div>
      </div>
      
      {/* Desktop nav */}
      <div className="hidden min-w-0 items-center justify-end gap-2 md:flex">
        <nav className="flex items-center gap-1 mr-2">
          {!loading && user && (
            <Link 
              href="/dashboard" 
              className="px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center gap-2"
              style={{
                background: pathname === '/dashboard' ? 'var(--editor-accent-subtle)' : 'transparent',
                color: pathname === '/dashboard' ? 'var(--editor-accent)' : 'var(--editor-text-muted)',
              }}
            >
              <FiGrid className="h-4 w-4" />
              <span>Dashboard</span>
            </Link>
          )}
          {!isWorkflowDetail && (
            <Link
              href="/tools"
              className="px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200"
              style={{
                color: 'var(--editor-text-muted)',
              }}
            >
              Free Tools
            </Link>
          )}
          {!isWorkflowDetail && false && (
            <div className="relative" ref={toolsMenuRef}>
              <button
                type="button"
                onClick={() => setToolsMenuOpen((prev) => !prev)}
                className="px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center gap-2"
                style={{
                  background: toolsMenuOpen ? 'var(--editor-accent-subtle)' : 'transparent',
                  color: toolsMenuOpen ? 'var(--editor-accent)' : 'var(--editor-text-muted)',
                }}
              >
                <span>Tools</span>
                <FiChevronDown className="h-4 w-4" />
              </button>
              {toolsMenuOpen && (
                <div
                  className="absolute right-0 mt-2 rounded-xl z-[70] overflow-hidden"
                  style={{
                    width: 'min(720px, calc(100vw - 1rem))',
                    maxHeight: 'min(560px, calc(100vh - 8rem))',
                    background: 'var(--editor-bg-elevated)',
                    border: '1px solid var(--editor-border)',
                    boxShadow: '0 10px 25px var(--editor-shadow)',
                  }}
                >
                  <div className="p-3 overflow-auto" style={{ maxHeight: 'min(560px, calc(100vh - 8rem))' }}>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {MANUAL_TOOL_PRESETS.map((tool) => (
                        <button
                          key={tool.kind}
                          type="button"
                          onClick={() => void handleCreateToolWorkflow(tool.kind)}
                          disabled={isCreatingToolWorkflow}
                          className="w-full px-3 py-2.5 text-left rounded-lg transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                          style={{
                            background: 'var(--editor-bg-secondary)',
                            color: 'var(--editor-text-primary)',
                            border: '1px solid var(--editor-border)',
                          }}
                          title={tool.description}
                        >
                          <div className="text-sm font-medium truncate">{tool.label}</div>
                          <div className="text-[11px] line-clamp-2" style={{ color: 'var(--editor-text-muted)' }}>{tool.description}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </nav>

        <div className="relative" ref={accountMenuRef}>
          <button
            type="button"
            onClick={() => setAccountMenuOpen((prev) => !prev)}
            className="p-2 rounded-lg transition-all duration-200 flex items-center justify-center"
            style={{
              background: 'var(--editor-bg-secondary)',
              color: 'var(--editor-text-secondary)',
              border: '1px solid var(--editor-border)',
            }}
            aria-label="Account menu"
            title="Account"
          >
            <FiUser className="h-5 w-5" />
          </button>

          {accountMenuOpen && (
            <div
              className="absolute right-0 mt-2 w-72 rounded-xl z-[70] overflow-hidden"
              style={{
                background: 'var(--editor-bg-elevated)',
                border: '1px solid var(--editor-border)',
                boxShadow: '0 10px 25px var(--editor-shadow)',
              }}
            >
              <div className="px-4 py-3">
                <div className="text-xs mb-1" style={{ color: 'var(--editor-text-muted)' }}>Signed in as</div>
                <div className="text-sm font-medium truncate" style={{ color: 'var(--editor-text-primary)' }}>
                  {!loading && user && !isAnonymous ? (user.email || 'Unknown') : 'Not signed in'}
                </div>
              </div>

              <div style={{ borderTop: '1px solid var(--editor-border)' }} />

              {isEditor && onReset && (
                <button
                  type="button"
                  onClick={() => {
                    onReset();
                    setAccountMenuOpen(false);
                  }}
                  className="w-full px-4 py-3 flex items-center gap-3 text-sm transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <FiRefreshCw className="h-4 w-4" />
                  <span className="font-medium">New Project</span>
                </button>
              )}

              <div style={{ borderTop: '1px solid var(--editor-border)' }} />

              <button
                type="button"
                onClick={handleSendFeedback}
                className="w-full px-4 py-3 flex items-center gap-3 text-sm transition-colors"
                style={{ color: 'var(--editor-text-primary)' }}
              >
                <FiMail className="h-4 w-4" />
                <span className="font-medium">Send feedback</span>
              </button>

              <div style={{ borderTop: '1px solid var(--editor-border)' }} />

              {!loading && (!user || isAnonymous) && (
                <button
                  type="button"
                  onClick={() => {
                    setAccountMenuOpen(false);
                    router.push('/auth');
                  }}
                  className="w-full px-4 py-3 flex items-center gap-3 text-sm transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <FiLogIn className="h-4 w-4" />
                  <span className="font-medium">Sign in</span>
                </button>
              )}

              {!loading && user && !isAnonymous && (
                <button
                  type="button"
                  onClick={async () => {
                    setAccountMenuOpen(false);
                    await signOut();
                    router.push('/auth');
                  }}
                  className="w-full px-4 py-3 flex items-center gap-3 text-sm transition-colors"
                  style={{ color: 'var(--editor-text-primary)' }}
                >
                  <FiLogOut className="h-4 w-4" />
                  <span className="font-medium">Sign out</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (!currentTheme) return;
                  setTheme(currentTheme === 'dark' ? 'light' : 'dark');
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-sm transition-colors"
                style={{ color: 'var(--editor-text-primary)' }}
              >
                {currentTheme === 'dark' ? <FiMoon className="h-4 w-4" /> : <FiSun className="h-4 w-4" />}
                <span className="font-medium">Theme</span>
                <span className="ml-auto text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  {currentTheme ? (currentTheme === 'dark' ? 'Dark' : 'Light') : ''}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mobile hamburger */}
      <div className="flex items-center gap-2 md:hidden">
        <button
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="p-2 rounded-lg transition-colors"
          style={{ color: 'var(--editor-text-primary)' }}
        >
          {mobileMenuOpen ? <FiX className="h-5 w-5" /> : <FiMenu className="h-5 w-5" />}
        </button>
      </div>
      </div>
    </header>

    {/* Mobile menu overlay */}
    {mobileMenuOpen && (
      <div 
        className="fixed inset-0 z-[60] md:hidden"
        style={{ background: 'var(--editor-overlay)' }}
        onClick={() => setMobileMenuOpen(false)}
      >
        <div 
          className="absolute top-0 right-0 w-72 h-full p-6 flex flex-col gap-4 overflow-y-auto"
          style={{ background: 'var(--editor-bg-primary)', borderLeft: '1px solid var(--editor-border)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between mb-4">
            <span className="font-semibold" style={{ color: 'var(--editor-text-primary)' }}>Menu</span>
            <button onClick={() => setMobileMenuOpen(false)} className="p-1" style={{ color: 'var(--editor-text-muted)' }}>
              <FiX className="h-5 w-5" />
            </button>
          </div>

          {!loading && user && (
            <Link 
              href="/dashboard"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors"
              style={{
                background: pathname === '/dashboard' ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-secondary)',
                color: pathname === '/dashboard' ? 'var(--editor-accent)' : 'var(--editor-text-primary)',
              }}
            >
              <FiGrid className="h-4 w-4" />
              Dashboard
            </Link>
          )}

          {!isWorkflowDetail && (
            <Link
              href="/tools"
              onClick={() => setMobileMenuOpen(false)}
              className="block w-full px-4 py-3 text-sm font-medium transition-colors rounded-lg"
              style={{
                color: 'var(--editor-text-primary)',
                background: 'var(--editor-bg-secondary)',
                border: '1px solid var(--editor-border)',
              }}
            >
              Free Tools
            </Link>
          )}
          {!isWorkflowDetail && false && (
            <div
              className="rounded-lg"
              style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
            >
              <button
                type="button"
                onClick={() => setMobileToolsOpen((prev) => !prev)}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium transition-colors"
                style={{ color: 'var(--editor-text-primary)' }}
              >
                <span>Tools</span>
                <FiChevronDown className={`h-4 w-4 transition-transform ${mobileToolsOpen ? 'rotate-180' : ''}`} />
              </button>
              {mobileToolsOpen && (
                <div style={{ borderTop: '1px solid var(--editor-border)' }}>
                  {MANUAL_TOOL_PRESETS.map((tool) => (
                    <button
                      key={tool.kind}
                      type="button"
                      onClick={() => void handleCreateToolWorkflow(tool.kind)}
                      disabled={isCreatingToolWorkflow}
                      className="w-full text-left px-4 py-2.5 text-sm transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                      style={{ color: 'var(--editor-text-primary)' }}
                      title={tool.description}
                    >
                      <div className="font-medium">{tool.label}</div>
                      <div className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>{tool.description}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {isEditor && onReset && (
            <button 
              type="button"
              onClick={() => { onReset(); setMobileMenuOpen(false); }}
              className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors w-full text-left"
              style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
            >
              <FiRefreshCw className="h-4 w-4" />
              New Project
            </button>
          )}

          <button
            type="button"
            onClick={handleSendFeedback}
            className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors"
            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
          >
            <FiMail className="h-4 w-4" />
            Send feedback
          </button>

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => {
              if (!currentTheme) return;
              setTheme(currentTheme === 'dark' ? 'light' : 'dark');
            }}
            className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors"
            style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
          >
            {currentTheme === 'dark' ? <FiMoon className="h-4 w-4" /> : <FiSun className="h-4 w-4" />}
            Theme
            <span className="ml-auto text-xs" style={{ color: 'var(--editor-text-muted)' }}>
              {currentTheme ? (currentTheme === 'dark' ? 'Dark' : 'Light') : ''}
            </span>
          </button>

          {!loading && (!user || isAnonymous) && (
            <Link
              href="/auth"
              onClick={() => setMobileMenuOpen(false)}
              className="flex items-center justify-center px-4 py-3 rounded-lg text-sm font-medium transition-colors"
              style={{ background: 'var(--editor-accent)', color: '#000' }}
            >
              Sign in
            </Link>
          )}

          {!loading && user && !isAnonymous && (
            <div className="space-y-2">
              <div 
                className="px-4 py-2 text-sm rounded-lg truncate"
                style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-secondary)', border: '1px solid var(--editor-border)' }}
              >
                {user.email}
              </div>
              <button
                onClick={async () => { await signOut(); router.push('/auth'); setMobileMenuOpen(false); }}
                className="w-full px-4 py-2 rounded-lg text-sm transition-colors text-left"
                style={{ color: 'var(--editor-text-muted)' }}
              >
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    )}
    </>
  )
}

export default Header
