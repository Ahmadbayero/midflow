'use client'

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { useAuth } from '@/context/AuthProvider';
import { resetAppState } from '@/utils/stateReset';
import { TaskInputForm } from '@/components/home/TaskInputForm';
import { GlowingEffect } from '@/components/ui/glowing-effect';
import {
  Zap,
  ArrowRight,
  Workflow,
  Wand2,
  PenTool,
  MonitorPlay,
} from 'lucide-react';

import { listTemplates } from '@/services/templateService';
import { Template } from '@/types/workflow';

const SECTION_IDS = ['hero', 'features', 'final'] as const;
type HomeSectionId = (typeof SECTION_IDS)[number];
type HeroMediaKind = 'video' | 'image';

type HeroMediaTile = {
  key: string;
  src: string;
  kind: HeroMediaKind;
};

const HERO_IMAGE_SLOT_INDEXES = new Set([1, 4, 8, 12, 16]);

const HERO_TILE_SPANS = [
  'col-span-2 row-span-2',
  'col-span-1 row-span-2',
  'col-span-2 row-span-1',
  'col-span-1 row-span-1',
  'col-span-2 row-span-2',
  'col-span-1 row-span-1',
  'col-span-2 row-span-1',
  'col-span-1 row-span-2',
  'col-span-2 row-span-1',
  'col-span-1 row-span-1',
  'col-span-2 row-span-2',
  'col-span-1 row-span-1',
  'col-span-2 row-span-1',
  'col-span-1 row-span-2',
  'col-span-2 row-span-1',
  'col-span-1 row-span-1',
  'col-span-2 row-span-2',
  'col-span-1 row-span-1',
  'col-span-2 row-span-1',
  'col-span-1 row-span-2',
] as const;

const resolveTemplateMediaUrl = (p?: string | null): string => {
  if (!p) return '';
  try {
    const url = String(p).trim();
    if (!url) return '';

    if (url.startsWith('http://') || url.startsWith('https://')) {
      try {
        if (url.includes('/storage/v1/object/sign/') && !/([?&])token=/.test(url)) {
          return url.replace('/storage/v1/object/sign/', '/storage/v1/object/public/');
        }
      } catch {}
      return url;
    }

    const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
    const supabaseBase = process.env.NEXT_PUBLIC_SUPABASE_URL || '';

    // Compatibility: template metadata may still return image paths under /static/templates/*.png.
    // Hero images are now stored in /static/hero/*.png.
    const templateCardImageMatch = url.match(/^\/?static\/templates\/([^/]+\.(png|jpg|jpeg|webp|gif))$/i);
    if (templateCardImageMatch?.[1]) {
      return `${apiBase}/static/hero/${templateCardImageMatch[1]}`;
    }

    if (url.startsWith('static://')) {
      return `${apiBase}/static/${url.slice('static://'.length).replace(/^\/*/, '')}`;
    }
    if (url.startsWith('/static/')) {
      return `${apiBase}/static/${url.slice('/static/'.length).replace(/^\/*/, '')}`;
    }
    if (url.startsWith('static/')) {
      return `${apiBase}/static/${url.slice('static/'.length).replace(/^\/*/, '')}`;
    }

    if (supabaseBase && (url.startsWith('/storage/v1/') || url.startsWith('storage/v1/'))) {
      let rel = url.startsWith('/') ? url : `/${url}`;
      if (rel.startsWith('/storage/v1/object/sign/')) {
        rel = rel.replace('/storage/v1/object/sign/', '/storage/v1/object/public/');
      }
      return `${supabaseBase.replace(/\/$/, '')}${rel}`;
    }

    if (/\.(png|jpg|jpeg|webp|gif|mp4|webm|mov|m4v)$/i.test(url)) {
      return `${apiBase}/static/${url.replace(/^\/*/, '')}`;
    }

    if (url.startsWith('/')) return `${apiBase}${url}`;
    return `${apiBase}/${url}`;
  } catch {
    return '';
  }
};

const inferMediaKind = (src: string, fallback: HeroMediaKind = 'image'): HeroMediaKind => {
  const base = String(src || '').toLowerCase().split('?', 1)[0].split('#', 1)[0];
  if (base.endsWith('.mp4') || base.endsWith('.webm') || base.endsWith('.mov') || base.endsWith('.m4v')) {
    return 'video';
  }
  if (base.endsWith('.jpg') || base.endsWith('.jpeg') || base.endsWith('.png') || base.endsWith('.webp') || base.endsWith('.gif')) {
    return 'image';
  }
  return fallback;
};

const buildHeroMediaTiles = (templates: Template[]): HeroMediaTile[] => {
  const candidates: HeroMediaTile[] = [];

  for (const template of templates || []) {
    const imageSrc = resolveTemplateMediaUrl(template.image_url);
    if (imageSrc) {
      candidates.push({
        key: `${template.id}-image`,
        src: imageSrc,
        kind: 'image',
      });
    }

    const variations = Array.isArray(template.variations) ? template.variations : [];
    for (const variation of variations) {
      const previewSrc = resolveTemplateMediaUrl(variation.preview_video_url);
      if (!previewSrc) continue;
      candidates.push({
        key: `${template.id}-${variation.id}`,
        src: previewSrc,
        kind: inferMediaKind(previewSrc, 'video'),
      });
    }
  }

  const videos = candidates.filter((item) => item.kind === 'video');
  const images = candidates.filter((item) => item.kind === 'image');
  const ordered: HeroMediaTile[] = [];

  for (let i = 0; i < HERO_TILE_SPANS.length; i += 1) {
    const wantsImage = HERO_IMAGE_SLOT_INDEXES.has(i);

    if (wantsImage && images.length > 0) {
      ordered.push(images.shift() as HeroMediaTile);
      continue;
    }
    if (videos.length > 0) {
      ordered.push(videos.shift() as HeroMediaTile);
      continue;
    }
    if (images.length > 0) {
      ordered.push(images.shift() as HeroMediaTile);
      continue;
    }
    if (candidates.length > 0) {
      const fallback = candidates[i % candidates.length];
      ordered.push({ ...fallback, key: `${fallback.key}-dup-${i}` });
      continue;
    }
    ordered.push({ key: `placeholder-${i}`, src: '', kind: 'image' });
  }

  return ordered;
};

const HomePage = () => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<HomeSectionId, HTMLElement | null>>({
    hero: null,
    features: null,
    final: null,
  });
  const { user, loading, isAnonymous } = useAuth();
  const [revealedSections, setRevealedSections] = useState<Record<HomeSectionId, boolean>>({
    hero: true,
    features: false,
    final: false,
  });
  const [heroMediaTiles, setHeroMediaTiles] = useState<HeroMediaTile[]>([]);
  const isSignedIn = !loading && !!user && !isAnonymous;

  // Clear stale workflow/editor state on landing
  useEffect(() => {
    try { resetAppState(); } catch {}
  }, []);

  const handleReset = () => {
    resetAppState();
  };

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setRevealedSections((prev) => {
          let didChange = false;
          const next = { ...prev };

          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const id = entry.target.getAttribute('data-home-section-id') as HomeSectionId | null;
            if (!id || next[id]) continue;
            next[id] = true;
            didChange = true;
          }

          return didChange ? next : prev;
        });
      },
      {
        root: container,
        threshold: 0.35,
      }
    );

    const sections = SECTION_IDS
      .map((id) => sectionRefs.current[id])
      .filter((node): node is HTMLElement => !!node);

    sections.forEach((section) => observer.observe(section));

    return () => observer.disconnect();
  }, []);

  const setSectionRef = (id: HomeSectionId) => (node: HTMLElement | null) => {
    sectionRefs.current[id] = node;
  };

  useEffect(() => {
    let isCancelled = false;

    const loadHeroMedia = async () => {
      try {
        const templates = await listTemplates();
        if (isCancelled) return;
        setHeroMediaTiles(buildHeroMediaTiles(Array.isArray(templates) ? templates : []));
      } catch {
        if (!isCancelled) {
          setHeroMediaTiles(buildHeroMediaTiles([]));
        }
      }
    };

    void loadHeroMedia();
    return () => {
      isCancelled = true;
    };
  }, []);

  const getSectionRevealClass = (id: HomeSectionId) => (
    revealedSections[id] ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
  );

  const features = [
    {
      icon: Wand2,
      title: 'Cutting-Edge AI Models',
      description: 'Access the latest image and video generation models from different providers, all in one place. Generate, edit, upscale, and stylize.',
    },
    {
      icon: Workflow,
      title: 'Structured Workflows',
      description: 'Break complex projects into ordered steps. Upload, process, generate, and export — each step feeds into the next automatically.',
    },
    {
      icon: PenTool,
      title: 'Built-in Editor',
      description: 'Draw selections, create masks, compose on a timeline. A real canvas and timeline editor built right into your workflow.',
    },
    {
      icon: MonitorPlay,
      title: 'End-to-End Creation',
      description: 'From raw assets to finished deliverables. Generate images, animate them into videos, add voiceovers, and export — all without leaving MidFlow.',
    },
  ];

  const howItWorks = [
    { step: '1', title: 'Describe your project', description: 'Tell MidFlow what you want to create — a product ad, explainer video, or image set.' },
    { step: '2', title: 'AI builds your workflow', description: 'MidFlow arranges the right AI tools into a step-by-step pipeline you can see and edit.' },
    { step: '3', title: 'Refine & run', description: 'Tweak prompts, choose models, draw selections in the editor, then hit run. Results appear instantly.' },
  ];

  return (
    <main className="relative h-screen overflow-hidden">
      {/* Clean background */}
      <div className="fixed inset-0" style={{ background: 'var(--editor-bg-primary)' }} />

      <Header onReset={handleReset} />
      <div
        ref={scrollContainerRef}
        className="relative z-10 h-screen overflow-y-auto"
      >
        {/* Hero Section */}
        <section
          ref={setSectionRef('hero')}
          data-home-section-id="hero"
          className="relative min-h-screen pt-28 sm:pt-32 pb-10 sm:pb-14 overflow-hidden"
        >
          <div className="absolute inset-0" style={{ background: 'var(--home-hero-bg)' }} />

          <div className="absolute inset-x-0 bottom-0 h-[50%] sm:h-[54%]">
            <div className="absolute inset-0 grid grid-cols-6 sm:grid-cols-8 lg:grid-cols-10 auto-rows-[64px] sm:auto-rows-[74px] lg:auto-rows-[86px] gap-2 sm:gap-3 p-3 sm:p-4">
              {(heroMediaTiles.length ? heroMediaTiles : buildHeroMediaTiles([])).map((tile, i) => (
                <div
                  key={tile.key}
                  className={`relative overflow-hidden rounded-2xl ${HERO_TILE_SPANS[i % HERO_TILE_SPANS.length]}`}
                  style={{ background: 'var(--home-hero-tile-bg)' }}
                >
                  {tile.src ? (
                    tile.kind === 'video' ? (
                      <video
                        src={tile.src}
                        className="w-full h-full object-cover"
                        playsInline
                        muted
                        loop
                        autoPlay
                      />
                    ) : (
                      <img
                        src={tile.src}
                        alt="Template background preview"
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    )
                  ) : (
                    <div
                      className="w-full h-full"
                      style={{ background: 'var(--home-hero-placeholder-bg)' }}
                    />
                  )}
                  <div className="absolute inset-0" style={{ background: 'var(--home-hero-overlay)' }} />
                </div>
              ))}
            </div>

            <div
              className="absolute inset-0"
              style={{ background: 'var(--home-hero-fade)' }}
            />
          </div>

          <div
            className="absolute inset-x-0 top-[43%] sm:top-[46%] h-28 sm:h-36 pointer-events-none"
            style={{ background: 'var(--home-hero-top-fade)' }}
          />

          <div className={`relative z-10 container mx-auto px-4 sm:px-6 max-w-4xl transition-all duration-700 ease-out ${getSectionRevealClass('hero')}`}>
            <div className="text-center mb-10 sm:mb-12 transition-all duration-700 ease-out">
              <h1 className="text-4xl sm:text-5xl md:text-6xl font-bold mb-4 sm:mb-6 leading-tight" style={{ color: 'var(--editor-text-primary)' }}>
                Create stunning content<br className="hidden sm:block" />
                <span style={{ color: 'var(--editor-accent)' }}>with AI workflows</span>
              </h1>

              <p className="text-base sm:text-lg md:text-xl max-w-2xl mx-auto leading-relaxed px-2" style={{ color: 'var(--editor-text-muted)' }}>
                MidFlow gives you access to cutting-edge image and video AI models, arranged in structured workflow steps.
                Go from idea to finished content — generate, edit, stylize, and export, all in one place.
              </p>
            </div>

            <div className="transition-all duration-700 ease-out" style={{ transitionDelay: revealedSections.hero ? '120ms' : '0ms' }}>
              <TaskInputForm />
            </div>
          </div>
        </section>

        {/* Features + Final sections wrapper with shared pipeline SVG background */}
        <div className="relative" style={{ background: 'var(--home-sections-bg)' }}>
          {/* Pipeline SVG background spanning features + final sections */}
          <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
            <svg className="absolute inset-0 w-full h-full" style={{ opacity: 'var(--home-sections-svg-opacity)' }} xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" viewBox="0 0 1440 1600">
              <defs>
                <linearGradient id="home-section-ribbon" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#7c3aed" stopOpacity="0" />
                  <stop offset="18%" stopColor="#7c3aed" stopOpacity="0.16" />
                  <stop offset="48%" stopColor="#8b5cf6" stopOpacity="0.08" />
                  <stop offset="78%" stopColor="#a78bfa" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#a78bfa" stopOpacity="0" />
                </linearGradient>
                <linearGradient id="home-section-frame" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.18" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0.03" />
                </linearGradient>
                <linearGradient id="home-section-grid" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
                  <stop offset="50%" stopColor="#ffffff" stopOpacity="0.04" />
                  <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
                </linearGradient>
                <radialGradient id="home-section-core" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0" />
                </radialGradient>
                <filter id="home-section-blur">
                  <feGaussianBlur stdDeviation="36" />
                </filter>
              </defs>
              <g>
                <path d="M 0 220 H 1440" fill="none" stroke="url(#home-section-grid)" strokeWidth="1" />
                <path d="M 0 640 H 1440" fill="none" stroke="url(#home-section-grid)" strokeWidth="1" />
                <path d="M 0 1080 H 1440" fill="none" stroke="url(#home-section-grid)" strokeWidth="1" />
                <path d="M 360 0 V 1600" fill="none" stroke="url(#home-section-grid)" strokeWidth="1" />
                <path d="M 1080 0 V 1600" fill="none" stroke="url(#home-section-grid)" strokeWidth="1" />
              </g>
              <g filter="url(#home-section-blur)">
                <ellipse cx="720" cy="520" rx="240" ry="120" fill="url(#home-section-core)" />
                <ellipse cx="740" cy="1140" rx="220" ry="110" fill="url(#home-section-core)" />
              </g>
              <g>
                <rect x="34" y="318" width="186" height="124" rx="28" fill="rgba(255,255,255,0.012)" stroke="url(#home-section-frame)" />
                <rect x="50" y="334" width="154" height="70" rx="16" fill="none" stroke="rgba(255,255,255,0.05)" />
                <path d="M 50 420 H 204" fill="none" stroke="rgba(255,255,255,0.05)" />
                <circle cx="72" cy="432" r="5" fill="rgba(139,92,246,0.2)" />
                <path d="M 90 432 H 152" fill="none" stroke="rgba(255,255,255,0.05)" strokeLinecap="round" />
              </g>
              <g>
                <rect x="1220" y="178" width="182" height="138" rx="30" fill="rgba(255,255,255,0.012)" stroke="url(#home-section-frame)" />
                <rect x="1238" y="196" width="146" height="86" rx="20" fill="none" stroke="rgba(255,255,255,0.05)" />
                <path d="M 1238 298 H 1384" fill="none" stroke="rgba(255,255,255,0.05)" />
                <circle cx="1258" cy="330" r="6" fill="rgba(167,139,250,0.22)" />
                <circle cx="1280" cy="330" r="6" fill="rgba(139,92,246,0.14)" />
                <circle cx="1302" cy="330" r="6" fill="rgba(139,92,246,0.09)" />
              </g>
              <g>
                <rect x="30" y="1112" width="192" height="142" rx="32" fill="rgba(255,255,255,0.012)" stroke="url(#home-section-frame)" />
                <path d="M 56 1150 H 196" fill="none" stroke="rgba(255,255,255,0.05)" strokeLinecap="round" />
                <path d="M 56 1178 H 176" fill="none" stroke="rgba(255,255,255,0.04)" strokeLinecap="round" />
                <path d="M 56 1206 H 146" fill="none" stroke="rgba(255,255,255,0.03)" strokeLinecap="round" />
                <rect x="56" y="1228" width="118" height="12" rx="6" fill="rgba(139,92,246,0.08)" />
              </g>
              <g>
                <rect x="1210" y="1102" width="200" height="154" rx="34" fill="rgba(255,255,255,0.012)" stroke="url(#home-section-frame)" />
                <rect x="1232" y="1132" width="156" height="60" rx="18" fill="none" stroke="rgba(255,255,255,0.05)" />
                <path d="M 1232 1218 H 1388" fill="none" stroke="rgba(255,255,255,0.05)" />
                <path d="M 1232 1244 H 1342" fill="none" stroke="rgba(255,255,255,0.03)" />
              </g>
              <g>
                <path d="M 206 384 C 418 292, 592 282, 734 316 S 1024 402, 1228 322" fill="none" stroke="url(#home-section-ribbon)" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M 214 1184 C 420 1128, 596 1084, 744 1108 S 1002 1216, 1212 1188" fill="none" stroke="url(#home-section-ribbon)" strokeWidth="2.5" strokeLinecap="round" />
                <path d="M 736 328 C 746 560, 744 784, 738 1016" fill="none" stroke="url(#home-section-ribbon)" strokeWidth="1.5" strokeLinecap="round" />
                <circle cx="734" cy="316" r="10" fill="rgba(139,92,246,0.16)" stroke="rgba(139,92,246,0.2)" />
                <circle cx="738" cy="1016" r="10" fill="rgba(139,92,246,0.16)" stroke="rgba(139,92,246,0.2)" />
                <circle cx="1052" cy="372" r="7" fill="rgba(167,139,250,0.16)" />
                <circle cx="512" cy="1134" r="7" fill="rgba(167,139,250,0.16)" />
              </g>
            </svg>
            <div className="absolute inset-x-0 top-0 h-28" style={{ background: 'linear-gradient(180deg, var(--editor-bg-primary) 0%, transparent 100%)' }} />
            <div className="absolute inset-x-0 bottom-0 h-36" style={{ background: 'linear-gradient(0deg, var(--editor-bg-primary) 0%, transparent 100%)' }} />
            <div className="absolute inset-y-0 left-0 w-24" style={{ background: 'linear-gradient(90deg, var(--editor-bg-primary) 0%, transparent 100%)' }} />
            <div className="absolute inset-y-0 right-0 w-24" style={{ background: 'linear-gradient(270deg, var(--editor-bg-primary) 0%, transparent 100%)' }} />
          </div>

        {/* Features Section */}
        <section
          ref={setSectionRef('features')}
          data-home-section-id="features"
          className="relative min-h-screen flex items-center"
          style={{ borderTop: '1px solid var(--editor-border)' }}
        >
          <div className={`container mx-auto px-4 sm:px-6 max-w-5xl transition-all duration-700 ease-out ${getSectionRevealClass('features')}`}>
            <div className="text-center mb-10 sm:mb-14">
              <h2 className="text-2xl sm:text-3xl font-bold mb-3 tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
                Everything you need for AI content
              </h2>
              <p className="text-sm sm:text-base max-w-xl mx-auto" style={{ color: 'var(--editor-text-muted)' }}>
                A complete toolkit that combines the best AI models with a professional editor, so you can create end-to-end without juggling tools.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
              {features.map((feature, i) => (
                <div
                  key={feature.title}
                  className={`relative overflow-hidden p-5 sm:p-6 rounded-xl transition-all duration-500 ease-out group ${
                    revealedSections.features ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
                  }`}
                  style={{
                    background: 'var(--home-feature-card-bg)',
                    border: '1px solid var(--editor-border)',
                    boxShadow: 'var(--home-feature-card-shadow)',
                    transitionDelay: revealedSections.features ? `${120 + i * 90}ms` : '0ms',
                  }}
                >
                  <GlowingEffect
                    spread={34}
                    proximity={76}
                    inactiveZone={0.2}
                    borderWidth={1.5}
                    movementDuration={0.22}
                  />
                  {/* Subtle gradient accent in top-right corner */}
                  <div className="absolute -top-12 -right-12 w-32 h-32 rounded-full opacity-0 group-hover:opacity-100 transition-opacity duration-500" style={{ background: 'var(--home-feature-card-glow)' }} />
                  <div className="relative z-10">
                    <div
                      className="w-10 h-10 rounded-xl flex items-center justify-center mb-4"
                      style={{ background: 'linear-gradient(135deg, rgba(139,92,246,0.15), rgba(139,92,246,0.05))', border: '1px solid rgba(139,92,246,0.15)' }}
                    >
                      <feature.icon className="w-5 h-5" style={{ color: 'var(--editor-accent)' }} />
                    </div>
                    <h3 className="text-base sm:text-lg font-semibold mb-2 tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
                      {feature.title}
                    </h3>
                    <p className="text-sm leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                      {feature.description}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Final Section: How it works + CTA + Footer */}
        <section
          ref={setSectionRef('final')}
          data-home-section-id="final"
          className="relative min-h-screen flex flex-col justify-between"
        >
          <div>
            <div className={`py-16 sm:py-20 transition-all duration-700 ease-out ${getSectionRevealClass('final')}`} >
              <div className="container mx-auto px-4 sm:px-6 max-w-4xl">
                <div className="text-center mb-10 sm:mb-14">
                  <h2 className="text-2xl sm:text-3xl font-bold mb-3 tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
                    How it works
                  </h2>
                  <p className="text-sm sm:text-base max-w-xl mx-auto" style={{ color: 'var(--editor-text-muted)' }}>
                    From description to deliverable in three simple steps.
                  </p>
                </div>

                {/* Pipeline steps with connecting line */}
                <div className="relative">
                  {/* Connecting line behind the steps */}
                  <div className="hidden sm:block absolute top-5 left-[calc(16.67%+20px)] right-[calc(16.67%+20px)] h-px" style={{ background: 'var(--home-pipeline-line)' }} />
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 sm:gap-8">
                    {howItWorks.map((item, i) => (
                      <div
                        key={item.step}
                        className={`text-center sm:text-left transition-all duration-500 ease-out ${
                          revealedSections.final ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-6'
                        }`}
                        style={{ transitionDelay: revealedSections.final ? `${130 + i * 90}ms` : '0ms' }}
                      >
                        <div
                          className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-semibold mx-auto sm:mx-0 mb-4 relative"
                          style={{ background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))', color: 'var(--editor-accent-text)', boxShadow: '0 0 20px rgba(139,92,246,0.2)' }}
                        >
                          {item.step}
                        </div>
                        <h3 className="text-base sm:text-lg font-semibold mb-2 tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
                          {item.title}
                        </h3>
                        <p className="text-sm leading-relaxed" style={{ color: 'var(--editor-text-muted)' }}>
                          {item.description}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="py-16 sm:py-20 relative">
              {/* CTA background glow */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none" aria-hidden="true">
                <div className="w-[500px] h-[300px] rounded-full" style={{ background: 'var(--home-cta-glow)' }} />
              </div>
              <div
                className={`container mx-auto px-4 sm:px-6 max-w-3xl text-center relative z-10 transition-all duration-700 ease-out ${
                  revealedSections.final ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-8'
                }`}
                style={{ transitionDelay: revealedSections.final ? '260ms' : '0ms' }}
              >
                <h2 className="text-2xl sm:text-3xl font-bold mb-3 tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
                  Ready to create?
                </h2>
                <p className="text-sm sm:text-base mb-8 max-w-lg mx-auto" style={{ color: 'var(--editor-text-muted)' }}>
                  Describe what you want to build and let MidFlow handle the rest. No complex setup required.
                </p>
                <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                  {/* <Link
                    href="/auth"
                    className="px-6 py-3 rounded-xl font-medium text-sm transition-all duration-200 inline-flex items-center gap-2 hover:brightness-110"
                    style={{ background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))', color: 'var(--editor-accent-text)', boxShadow: '0 4px 20px rgba(139,92,246,0.25)' }}
                  >
                    Get started free
                    <ArrowRight className="w-4 h-4" />
                  </Link> */}
                  {!loading && !isSignedIn && (
                    <Link
                      href="/auth"
                      className="px-6 py-3 rounded-xl font-medium text-sm transition-all duration-200 inline-flex items-center gap-2 hover:brightness-110"
                      style={{ background: 'linear-gradient(135deg, var(--editor-gradient-start), var(--editor-gradient-end))', color: 'var(--editor-accent-text)', boxShadow: '0 4px 20px rgba(139,92,246,0.25)' }}
                    >
                      Start for free
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  )}
                  {!loading && isSignedIn && (
                    <Link
                      href="/dashboard"
                      className="relative overflow-hidden px-6 py-3 rounded-xl font-medium text-sm transition-all duration-200"
                      style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)', border: '1px solid var(--editor-border)' }}
                    >
                      <GlowingEffect
                        spread={28}
                        proximity={70}
                        inactiveZone={0.16}
                        borderWidth={1.5}
                        movementDuration={0.2}
                      />
                      <span className="relative z-10">View dashboard</span>
                    </Link>
                  )}
                </div>
              </div>
            </div>
          </div>

          <footer className="py-6 sm:py-8" style={{ borderTop: '1px solid var(--editor-border)' }}>
            <div className="container mx-auto px-4 sm:px-6 max-w-5xl">
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4" style={{ color: 'var(--editor-accent)' }} />
                  <span className="text-sm font-medium" style={{ color: 'var(--editor-text-muted)' }}>MidFlow</span>
                </div>
                <span className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>(c) 2025 MidFlow. All rights reserved.</span>
              </div>
            </div>
          </footer>
        </section>
        </div>
      </div>
    </main>
  );
};

export default HomePage;
