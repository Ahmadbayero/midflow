'use client'

import Link from 'next/link'
import { useAuth } from '@/context/AuthProvider'
import {
  AudioLines,
  Captions,
  ImageUp,
  Scissors,
  Sparkles,
  Video,
  Zap,
  ArrowRight,
  CheckCircle2,
  Eye,
  Layers,
  Workflow,
  DollarSign,
  Store,
  Rocket,
  Wand2,
} from 'lucide-react'
import { PUBLIC_TOOLS } from '@/lib/tools/catalog'

const TOOL_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  'background-remover': Scissors,
  'image-upscaler': ImageUp,
  'transcription': Captions,
  'generate-images': Sparkles,
  'apply-styles': Sparkles,
  'generate-video': Video,
  'style-video': Video,
  'character-replacement': Video,
  'lip-sync-video': Video,
  'auto-caption': Captions,
  'text-to-speech': AudioLines,
  'analyze-reference-media': Video,
}

const TOOL_TAGS: Record<string, string> = {
  'background-remover': 'Image',
  'image-upscaler': 'Image',
  'transcription': 'Audio',
  'generate-images': 'Image',
  'apply-styles': 'Image',
  'generate-video': 'Video',
  'style-video': 'Video',
  'character-replacement': 'Video',
  'lip-sync-video': 'Video',
  'auto-caption': 'Video',
  'text-to-speech': 'Audio',
  'analyze-reference-media': 'Video',
}

export default function ToolsLandingClient() {
  const { user, loading } = useAuth()
  const isSignedIn = !!user && !loading

  return (
    <div className="min-h-full w-full" style={{ background: 'var(--editor-bg-primary)' }}>
      <style>{`
        @keyframes mft-float {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-20px) rotate(3deg); }
        }
        @keyframes mft-float-slow {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-12px); }
        }
        @keyframes mft-pulse-glow {
          0%, 100% { opacity: 0.4; transform: scale(1); }
          50% { opacity: 0.7; transform: scale(1.05); }
        }
        @keyframes mft-gradient-shift {
          0% { background-position: 0% 50%; }
          50% { background-position: 100% 50%; }
          100% { background-position: 0% 50%; }
        }
        @keyframes mft-fade-up {
          from { opacity: 0; transform: translateY(24px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes mft-dash {
          to { stroke-dashoffset: -40; }
        }
        @keyframes mft-spin-slow {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .mft-anim-float { animation: mft-float 6s ease-in-out infinite; }
        .mft-anim-float-slow { animation: mft-float-slow 4s ease-in-out infinite; }
        .mft-anim-pulse-glow { animation: mft-pulse-glow 5s ease-in-out infinite; }
        .mft-anim-fade-up { animation: mft-fade-up 0.7s ease-out both; }
        .mft-anim-dash { animation: mft-dash 2s linear infinite; }
        .mft-anim-spin-slow { animation: mft-spin-slow 20s linear infinite; }
        .mft-gradient-text {
          background: linear-gradient(135deg, var(--editor-accent), color-mix(in srgb, var(--editor-accent) 50%, #c084fc), var(--editor-accent));
          background-size: 200% auto;
          -webkit-background-clip: text;
          background-clip: text;
          -webkit-text-fill-color: transparent;
          animation: mft-gradient-shift 4s ease infinite;
        }
      `}</style>

      {/* Hero */}
      <section className="relative w-full overflow-hidden px-6 pt-20 pb-16 sm:pt-28 sm:pb-20">
        {/* Animated gradient orbs */}
        <div
          className="absolute top-[-10%] left-[10%] w-[400px] h-[400px] rounded-full pointer-events-none mft-anim-pulse-glow"
          style={{
            background: 'radial-gradient(circle, color-mix(in srgb, var(--editor-accent) 20%, transparent), transparent 70%)',
            filter: 'blur(60px)',
          }}
        />
        <div
          className="absolute top-[5%] right-[5%] w-[300px] h-[300px] rounded-full pointer-events-none mft-anim-pulse-glow"
          style={{
            background: 'radial-gradient(circle, color-mix(in srgb, #c084fc 15%, transparent), transparent 70%)',
            filter: 'blur(50px)',
            animationDelay: '2s',
          }}
        />

        {/* Floating SVG shapes */}
        <svg className="absolute top-[15%] left-[8%] w-16 h-16 pointer-events-none mft-anim-float" style={{ opacity: 0.15 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="12" cy="12" r="10" />
          <path d="M12 2v20M2 12h20" />
        </svg>
        <svg className="absolute top-[30%] right-[12%] w-20 h-20 pointer-events-none mft-anim-float-slow" style={{ opacity: 0.1, color: 'var(--editor-accent)' }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <polygon points="12,2 22,8.5 22,15.5 12,22 2,15.5 2,8.5" />
        </svg>
        <svg className="absolute bottom-[10%] left-[15%] w-12 h-12 pointer-events-none mft-anim-float" style={{ opacity: 0.12, animationDelay: '1.5s' }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="3" y="3" width="18" height="18" rx="3" transform="rotate(15 12 12)" />
        </svg>

        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'radial-gradient(ellipse 80% 50% at 50% 0%, color-mix(in srgb, var(--editor-accent) 8%, transparent), transparent)',
          }}
        />

        <div className="relative mx-auto max-w-5xl text-center">
          {/* Animated connecting lines SVG */}
          <svg className="absolute top-[-40px] left-1/2 -translate-x-1/2 w-[600px] h-[120px] pointer-events-none" style={{ opacity: 0.12 }} viewBox="0 0 600 120" fill="none">
            <path d="M50,100 Q150,20 300,60 T550,40" stroke="var(--editor-accent)" strokeWidth="2" strokeDasharray="8 6" className="mft-anim-dash" />
            <path d="M80,80 Q200,120 350,50 T520,90" stroke="var(--editor-accent)" strokeWidth="1.5" strokeDasharray="6 4" className="mft-anim-dash" style={{ animationDelay: '0.5s' }} />
            <circle cx="50" cy="100" r="4" fill="var(--editor-accent)" />
            <circle cx="300" cy="60" r="4" fill="var(--editor-accent)" />
            <circle cx="550" cy="40" r="4" fill="var(--editor-accent)" />
          </svg>

          <div
            className="inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] mb-6 mft-anim-fade-up"
            style={{
              background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
              color: 'var(--editor-accent)',
              border: '1px solid color-mix(in srgb, var(--editor-accent) 20%, transparent)',
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            100% Free · No Signup Required
          </div>
          <h1
            className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.1] mft-anim-fade-up"
            style={{ color: 'var(--editor-text-primary)', animationDelay: '0.1s' }}
          >
            Free AI Editing Tools
          </h1>
          <p
            className="mx-auto mt-5 max-w-2xl text-base sm:text-lg leading-relaxed mft-anim-fade-up"
            style={{ color: 'var(--editor-text-muted)', animationDelay: '0.2s' }}
          >
            Powerful AI tools for background removal, image upscaling, video generation, lip sync,
            transcription, and more — all free to use right in your browser.
          </p>
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3 mft-anim-fade-up" style={{ animationDelay: '0.3s' }}>
            <a
              href="#tools"
              className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold transition-all duration-200 hover:scale-[1.03] hover:shadow-lg"
              style={{
                background: 'var(--editor-accent)',
                color: '#000',
                boxShadow: '0 4px 20px color-mix(in srgb, var(--editor-accent) 30%, transparent)',
              }}
            >
              Browse Tools
              <ArrowRight className="h-4 w-4" />
            </a>
            {!isSignedIn && (
              <Link
                href="/auth"
                className="inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-semibold transition-all duration-200 hover:scale-[1.03]"
                style={{
                  background: 'var(--editor-bg-elevated)',
                  color: 'var(--editor-text-primary)',
                  border: '1px solid var(--editor-border)',
                }}
              >
                <Rocket className="h-4 w-4" style={{ color: 'var(--editor-accent)' }} />
                Sign Up for Ad-Free Experience
              </Link>
            )}
          </div>
        </div>
      </section>

      {/* Tools Grid */}
      <section id="tools" className="px-6 pb-20">
        <div className="mx-auto max-w-6xl">
          {/* <div className="mb-10 flex items-center gap-3">
            <h2 className="text-2xl font-bold" style={{ color: 'var(--editor-text-primary)' }}>
              All Tools
            </h2>
            <span
              className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
              style={{
                background: 'var(--editor-bg-elevated)',
                color: 'var(--editor-text-secondary)',
                border: '1px solid var(--editor-border)',
              }}
            >
              {PUBLIC_TOOLS.length} tools
            </span>
          </div> */}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {PUBLIC_TOOLS.map((tool, i) => {
              const Icon = TOOL_ICONS[tool.slug] || Sparkles
              const tag = TOOL_TAGS[tool.slug] || 'AI'
              return (
                <Link
                  key={tool.slug}
                  href={`/tools/${tool.slug}`}
                  className="group relative flex flex-col rounded-2xl p-5 transition-all duration-300 hover:scale-[1.03] mft-anim-fade-up"
                  style={{
                    // background: 'var(--editor-bg-elevated)',
                    border: '1px solid var(--editor-border)',
                    animationDelay: `${i * 0.06}s`,
                  }}
                >
                  {/* Hover glow */}
                  <div
                    className="absolute inset-0 rounded-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"
                    style={{
                      background: 'radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--editor-accent) 8%, transparent), transparent 70%)',
                    }}
                  />
                  <div className="relative flex items-start justify-between mb-3">
                    <div
                      className="flex h-11 w-11 items-center justify-center rounded-xl transition-transform duration-300 group-hover:scale-110"
                      style={{
                        background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                        color: 'var(--editor-accent)',
                      }}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                    <span
                      className="rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                      style={{
                        background: 'var(--editor-bg-secondary)',
                        color: 'var(--editor-text-muted)',
                      }}
                    >
                      {tag}
                    </span>
                  </div>
                  <h3
                    className="relative text-base font-semibold mb-1.5"
                    style={{ color: 'var(--editor-text-primary)' }}
                  >
                    {tool.label}
                  </h3>
                  <p
                    className="relative text-[13px] leading-relaxed line-clamp-2"
                    style={{ color: 'var(--editor-text-muted)' }}
                  >
                    {tool.description}
                  </p>
                  <div
                    className="relative mt-4 inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors"
                    style={{ color: 'var(--editor-accent)' }}
                  >
                    Open Tool
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
                  </div>
                </Link>
              )
            })}
          </div>
        </div>
      </section>

      {/* How It Works / Info Graphics */}
      <section className="px-6 pb-20">
        <div className="mx-auto max-w-5xl">
          <div
            className="relative rounded-3xl p-8 sm:p-12 overflow-hidden"
            style={{
              // background: 'var(--editor-bg-elevated)',
              border: '1px solid var(--editor-border)',
            }}
          >
            {/* Decorative SVG grid pattern */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ opacity: 0.04 }}>
              <defs>
                <pattern id="mft-grid" width="40" height="40" patternUnits="userSpaceOnUse">
                  <circle cx="20" cy="20" r="1.5" fill="var(--editor-text-primary)" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill="url(#mft-grid)" />
            </svg>

            <h2 className="relative text-center text-2xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
              How Free Tools Work
            </h2>
            <p className="relative text-center text-sm mb-12" style={{ color: 'var(--editor-text-muted)' }}>
              Simple, transparent, and genuinely free.
            </p>

            <div className="relative grid grid-cols-1 md:grid-cols-3 gap-8">
              {/* Step 1 */}
              <div className="flex flex-col items-center text-center">
                <div className="relative mb-4">
                  <div
                    className="absolute inset-0 rounded-2xl mft-anim-pulse-glow"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 15%, transparent)',
                      filter: 'blur(12px)',
                    }}
                  />
                  <div
                    className="relative flex h-14 w-14 items-center justify-center rounded-2xl"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                      color: 'var(--editor-accent)',
                      border: '1px solid color-mix(in srgb, var(--editor-accent) 20%, transparent)',
                    }}
                  >
                    <Zap className="h-6 w-6" />
                  </div>
                </div>
                <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--editor-accent)' }}>Step 1</div>
                <h3 className="text-base font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
                  Use Any Tool Free
                </h3>
                <p className="text-[13px] leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                  Pick a tool, upload your media, and get results instantly. No account, no credit card,
                  no hidden fees.
                </p>
              </div>

              {/* Step 2 */}
              <div className="flex flex-col items-center text-center">
                <div className="relative mb-4">
                  <div
                    className="absolute inset-0 rounded-2xl mft-anim-pulse-glow"
                    style={{
                      background: 'color-mix(in srgb, #c084fc 15%, transparent)',
                      filter: 'blur(12px)',
                      animationDelay: '1.5s',
                    }}
                  />
                  <div
                    className="relative flex h-14 w-14 items-center justify-center rounded-2xl"
                    style={{
                      background: 'color-mix(in srgb, #c084fc 10%, transparent)',
                      color: '#c084fc',
                      border: '1px solid color-mix(in srgb, #c084fc 20%, transparent)',
                    }}
                  >
                    <Eye className="h-6 w-6" />
                  </div>
                </div>
                <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: '#c084fc' }}>Step 2</div>
                <h3 className="text-base font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
                  Ads Cover the Cost
                </h3>
                <p className="text-[13px] leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                  We display lightweight ads on free tool pages to cover compute costs. This keeps the
                  tools free for everyone.
                </p>
              </div>

              {/* Step 3 */}
              <div className="flex flex-col items-center text-center">
                <div className="relative mb-4">
                  <div
                    className="absolute inset-0 rounded-2xl mft-anim-pulse-glow"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 15%, transparent)',
                      filter: 'blur(12px)',
                      animationDelay: '3s',
                    }}
                  />
                  <div
                    className="relative flex h-14 w-14 items-center justify-center rounded-2xl"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 10%, transparent)',
                      color: 'var(--editor-accent)',
                      border: '1px solid color-mix(in srgb, var(--editor-accent) 20%, transparent)',
                    }}
                  >
                    <Workflow className="h-6 w-6" />
                  </div>
                </div>
                <div className="text-[11px] font-bold uppercase tracking-wider mb-2" style={{ color: 'var(--editor-accent)' }}>Step 3</div>
                <h3 className="text-base font-semibold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
                  Upgrade for the Full Studio
                </h3>
                <p className="text-[13px] leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                  Sign up to remove ads and unlock the full Midflow Studio — multi-step workflows,
                  project saving, advanced models, and the ability to publish and earn.
                </p>
              </div>
            </div>

            {/* Connecting flow line SVG */}
            <svg className="absolute bottom-[40%] left-0 w-full h-[2px] pointer-events-none hidden md:block" style={{ opacity: 0.08 }} viewBox="0 0 800 2" preserveAspectRatio="none">
              <line x1="0" y1="1" x2="800" y2="1" stroke="var(--editor-accent)" strokeWidth="2" strokeDasharray="6 6" className="mft-anim-dash" />
            </svg>
          </div>
        </div>
      </section>

      {/* Comparison */}
      <section className="px-6 pb-20">
        <div className="mx-auto max-w-4xl">
          <div
            className="rounded-3xl overflow-hidden relative"
            style={{
              // background: 'var(--editor-bg-elevated)',
              border: '1px solid var(--editor-border)',
            }}
          >
            <div className="grid grid-cols-1 md:grid-cols-2">
              {/* Free Tier */}
              <div className="p-8" style={{ borderRight: '1px solid var(--editor-border)' }}>
                <div className="mb-4">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-wide"
                    style={{
                      background: 'var(--editor-bg-secondary)',
                      color: 'var(--editor-text-secondary)',
                    }}
                  >
                    <Eye className="h-3 w-3" />
                    Free Tools
                  </span>
                </div>
                <div className="text-3xl font-bold mb-1" style={{ color: 'var(--editor-text-primary)' }}>
                  $0
                </div>
                <p className="text-[13px] mb-6" style={{ color: 'var(--editor-text-muted)' }}>
                  No signup needed
                </p>
                <ul className="space-y-3">
                  {[
                    '12 AI tools available',
                    'Temporary results in your browser',
                    'Ads displayed to cover costs',
                  ].map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5 text-[13px]" style={{ color: 'var(--editor-text-secondary)' }}>
                      <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" style={{ color: 'var(--editor-text-muted)' }} />
                      {feat}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Studio Tier */}
              <div
                className="p-8 relative overflow-hidden"
                // style={{
                //   background: 'color-mix(in srgb, var(--editor-accent) 1%, var(--editor-bg-elevated))',
                // }}
              >
                {/* Animated gradient orb */}
                <div
                  className="absolute top-[-30px] right-[-30px] w-[200px] h-[200px] rounded-full pointer-events-none mft-anim-pulse-glow"
                  style={{
                    background: 'radial-gradient(circle, color-mix(in srgb, var(--editor-accent) 20%, transparent), transparent 70%)',
                    filter: 'blur(40px)',
                  }}
                />

                <div className="relative mb-4">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-semibold uppercase tracking-wide"
                    style={{
                      background: 'color-mix(in srgb, var(--editor-accent) 15%, transparent)',
                      color: 'var(--editor-accent)',
                    }}
                  >
                    <Sparkles className="h-3 w-3" />
                    Midflow Studio
                  </span>
                </div>
                <div className="relative text-3xl font-bold mb-1 mft-gradient-text">
                  Ad-Free
                </div>
                <p className="relative text-[13px] mb-6" style={{ color: 'var(--editor-text-muted)' }}>
                  Sign up to unlock everything
                </p>
                <ul className="relative space-y-3">
                  {[
                    { text: 'Zero ads, zero interruptions', icon: Eye },
                    { text: 'Multi-step AI workflow builder', icon: Workflow },
                    { text: 'Save & manage projects', icon: Layers },
                    { text: 'Publish workflows and earn from them', icon: DollarSign },
                    { text: 'Browse a catalog of workflows from other users', icon: Store },
                    { text: 'Advanced models & priority queue', icon: Zap },
                    { text: 'Full creative control with layers', icon: Wand2 },
                  ].map(({ text, icon: Icon }) => (
                    <li key={text} className="flex items-start gap-2.5 text-[13px]" style={{ color: 'var(--editor-text-primary)' }}>
                      <Icon className="h-4 w-4 mt-0.5 shrink-0" style={{ color: 'var(--editor-accent)' }} />
                      {text}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="px-6 pb-24">
        <div className="mx-auto max-w-3xl text-center">
          <div
            className="relative rounded-3xl p-10 sm:p-14 overflow-hidden"
            style={{
              // background: 'color-mix(in srgb, var(--editor-accent) 8%, var(--editor-bg-elevated))',
              border: '1px solid color-mix(in srgb, var(--editor-accent) 5%, var(--editor-border))',
            }}
          >
            {/* Animated background orbs */}
            <div
              className="absolute top-[-40px] left-[-40px] w-[250px] h-[250px] rounded-full pointer-events-none mft-anim-pulse-glow"
              style={{
                background: 'radial-gradient(circle, color-mix(in srgb, var(--editor-accent) 25%, transparent), transparent 70%)',
                filter: 'blur(50px)',
              }}
            />
            <div
              className="absolute bottom-[-40px] right-[-40px] w-[200px] h-[200px] rounded-full pointer-events-none mft-anim-pulse-glow"
              style={{
                background: 'radial-gradient(circle, color-mix(in srgb, #c084fc 20%, transparent), transparent 70%)',
                filter: 'blur(45px)',
                animationDelay: '2s',
              }}
            />

            {/* Rotating ring SVG */}
            <svg className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[400px] h-[400px] pointer-events-none mft-anim-spin-slow" style={{ opacity: 0.06 }} viewBox="0 0 200 200" fill="none">
              <circle cx="100" cy="100" r="80" stroke="var(--editor-accent)" strokeWidth="1" strokeDasharray="4 8" />
              <circle cx="100" cy="100" r="60" stroke="var(--editor-accent)" strokeWidth="1" strokeDasharray="2 6" />
              <circle cx="100" cy="100" r="95" stroke="#c084fc" strokeWidth="0.5" strokeDasharray="10 4" />
            </svg>

            <div className="relative">
              <Layers className="mx-auto h-10 w-10 mb-4 mft-anim-float-slow" style={{ color: 'var(--editor-accent)' }} />
              <h2 className="text-2xl sm:text-3xl font-bold mb-3" style={{ color: 'var(--editor-text-primary)' }}>
                Ready for the Full Power of Midflow?
              </h2>
              <p className="mx-auto max-w-xl text-sm sm:text-base mb-8" style={{ color: 'var(--editor-text-muted)' }}>
                {isSignedIn
                  ? 'You already have access to the full Midflow Studio. Start building multi-step AI workflows, publish them, and earn today.'
                  : 'Sign up for a free account to remove ads, save your work, publish workflows, and unlock the complete AI workflow builder.'}
              </p>
              {isSignedIn ? (
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-2 rounded-xl px-7 py-3.5 text-sm font-semibold transition-all duration-200 hover:scale-[1.03]"
                  style={{
                    background: 'var(--editor-accent)',
                    color: '#000',
                    boxShadow: '0 4px 20px color-mix(in srgb, var(--editor-accent) 30%, transparent)',
                  }}
                >
                  Go to Dashboard
                  <ArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <Link
                  href="/auth"
                  className="inline-flex items-center gap-2 rounded-xl px-7 py-3.5 text-sm font-semibold transition-all duration-200 hover:scale-[1.03]"
                  style={{
                    background: 'var(--editor-accent)',
                    color: '#000',
                    boxShadow: '0 4px 20px color-mix(in srgb, var(--editor-accent) 30%, transparent)',
                  }}
                >
                  <Rocket className="h-4 w-4" />
                  Sign Up Free
                </Link>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
