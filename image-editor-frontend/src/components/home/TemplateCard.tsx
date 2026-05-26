import React from 'react';
import { ArrowRight } from 'lucide-react';
import { Template } from '@/types/workflow';
import { GlowingEffect } from '@/components/ui/glowing-effect';

interface TemplateCardProps {
  template: Template;
  onClick: (template: Template) => void;
  isLoading?: boolean;
  index?: number;
}

const templateBackgrounds: Record<string, string> = {
  'ugc-ads':
    'radial-gradient(circle at 10% 0%, rgba(248,113,113,0.35) 0, transparent 55%), radial-gradient(circle at 80% 100%, rgba(251,191,36,0.25) 0, transparent 60%), linear-gradient(135deg, #020617 0%, #020617 35%, #111827 100%)',
  'explainer-video':
    'radial-gradient(circle at 0% 50%, rgba(129,140,248,0.35) 0, transparent 55%), radial-gradient(circle at 100% 0%, rgba(236,72,153,0.35) 0, transparent 60%), linear-gradient(135deg, #020617 0%, #111827 40%, #020617 100%)',
  'timelapse-video':
    'radial-gradient(circle at 0% 0%, rgba(56,189,248,0.35) 0, transparent 55%), radial-gradient(circle at 100% 100%, rgba(34,197,94,0.3) 0, transparent 60%), linear-gradient(135deg, #020617 0%, #020617 40%, #0f172a 100%)',
  'product-photos':
    'radial-gradient(circle at 15% 100%, rgba(250,204,21,0.35) 0, transparent 55%), radial-gradient(circle at 85% 0%, rgba(52,211,153,0.3) 0, transparent 60%), linear-gradient(135deg, #020617 0%, #020617 40%, #111827 100%)',
};

const getTemplateBackground = (id: string) => {
  return (
    templateBackgrounds[id] ||
    'radial-gradient(circle at top left, #1f2937 0%, #020617 60%, #000000 100%)'
  );
};

const resolvePreviewUrl = (value?: string | null): string => {
  if (!value) return '';
  try {
    const url = String(value).trim();
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
    if (url.startsWith('/')) return `${apiBase}${url}`;
    return `${apiBase}/${url}`;
  } catch {
    return '';
  }
};

export const TemplateCard: React.FC<TemplateCardProps> = ({ template, onClick, isLoading, index = 0 }) => {
  const isMarketplace = template.template_kind === 'marketplace';
  const metaLabel = isMarketplace
    ? (template.creator_display_name ? `By ${template.creator_display_name}` : 'Creator workflow')
    : 'Curated template';
  const previewSource = resolvePreviewUrl(template.preview?.src || template.preview?.raw || template.image_url);
  const previewKind = template.preview?.kind === 'video' ? 'video' : 'image';
  const [previewFailed, setPreviewFailed] = React.useState(false);
  const [isHovered, setIsHovered] = React.useState(false);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const normalizedBadge = String(template.badge || '').trim().toLowerCase();
  const showBadge = Boolean(template.badge) && normalizedBadge !== (isMarketplace ? 'creator' : 'curated');
  const descriptionText = String(template.description || '').trim();

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video || previewKind !== 'video') return;
    if (isHovered) {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
      return;
    }
    video.pause();
    try {
      video.currentTime = 0;
    } catch {}
  }, [isHovered, previewKind, previewSource]);

  return (
    <div 
      onClick={() => !isLoading && onClick(template)}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsHovered(true)}
      onBlur={() => setIsHovered(false)}
      className={`relative group rounded-xl overflow-hidden cursor-pointer transition-all duration-300 hover:scale-[1.02] ${isLoading ? 'opacity-70 pointer-events-none' : ''}`}
      style={{ 
        border: '1px solid var(--editor-border)',
        height: '220px', // Fixed height based on visual
        backgroundColor: 'var(--editor-bg-secondary)',
      }}
    >
      <GlowingEffect
        spread={34}
        proximity={76}
        inactiveZone={0.16}
        borderWidth={2}
        movementDuration={0.22}
      />
      {/* Background Image / Preview */}
      <div className="absolute inset-0 z-0">
        {previewSource && !previewFailed ? (
          previewKind === 'video' ? (
            <video
              ref={videoRef}
              src={previewSource}
              className="w-full h-full object-cover"
              muted
              loop
              playsInline
              preload="metadata"
              onError={() => setPreviewFailed(true)}
            />
          ) : (
            <img
              src={previewSource}
              alt={template.title}
              className="w-full h-full object-cover"
              loading="lazy"
              onError={() => setPreviewFailed(true)}
            />
          )
        ) : (
          <div 
            className="w-full h-full bg-cover bg-center template-bg-drift"
            style={{ 
              backgroundImage: getTemplateBackground(template.id),
              backgroundSize: '220% 220%',
              backgroundPosition: '0% 0%',
              filter: 'blur(3px) saturate(1.2) brightness(0.9)',
              animationDelay: `${index * -3}s`,
            }}
          />
        )}
        {/* Overlay gradient for text readability */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent" />
      </div>

      {/* Content */}
      <div className="relative z-10 p-5 flex flex-col h-full justify-between">
        <div className="flex justify-between items-start">
          <div className="max-w-[80%]">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-[0.12em]"
                style={{
                  background: 'rgba(255,255,255,0.12)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  color: 'rgba(255,255,255,0.82)',
                  backdropFilter: 'blur(10px)',
                }}
              >
                {isMarketplace ? 'Creator' : 'Curated'}
              </span>
              {showBadge && (
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-[0.12em]"
                  style={{
                    background: 'color-mix(in srgb, var(--editor-accent) 18%, rgba(255,255,255,0.06))',
                    border: '1px solid color-mix(in srgb, var(--editor-accent) 30%, rgba(255,255,255,0.12))',
                    color: 'rgba(255,255,255,0.92)',
                    backdropFilter: 'blur(10px)',
                  }}
                >
                  {template.badge}
                </span>
              )}
            </div>

            <h3 className="font-bold text-lg text-white leading-tight line-clamp-2 max-w-[13ch] sm:max-w-[15ch]">
              {template.title}
            </h3>
          </div>
        </div>

        {/* Bottom Area */}
        <div className="mt-4 transform translate-y-2 opacity-90 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300">
           {!isMarketplace && descriptionText && (
             <p className="text-xs text-gray-300 mb-2 line-clamp-2 max-w-[28ch]">
               {descriptionText}
             </p>
           )}
           <div className="text-[11px] mb-2" style={{ color: 'rgba(255,255,255,0.72)' }}>
             {metaLabel}
             {!isMarketplace && template.category ? ` · ${template.category}` : ''}
           </div>
           <div className="flex items-center text-xs text-gray-400 gap-1 group-hover:text-white">
             <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center gap-1">
               {isMarketplace ? 'View workflow' : 'Use template'} <ArrowRight className="w-3 h-3" />
             </span>
           </div>
        </div>
      </div>
      
      {/* Loading Overlay */}
      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/50 z-20">
          <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin" />
        </div>
      )}
    </div>
  );
};
