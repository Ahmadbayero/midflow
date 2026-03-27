import React from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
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

export const TemplateCard: React.FC<TemplateCardProps> = ({ template, onClick, isLoading, index = 0 }) => {
  return (
    <div 
      onClick={() => !isLoading && onClick(template)}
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
        <div 
          className="w-full h-full bg-cover bg-center template-bg-drift"
          style={{ 
            backgroundImage: getTemplateBackground(template.id),
            // Larger virtual canvas so background-position animation is obvious
            backgroundSize: '220% 220%',
            backgroundPosition: '0% 0%',
            // Slightly less blur and brighter so motion is more visible
            filter: 'blur(3px) saturate(1.35) brightness(0.9)',
            animationDelay: `${index * -3}s`,
          }}
        />
        {/* Overlay gradient for text readability */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/15 to-transparent" />
      </div>

      {/* Content */}
      <div className="relative z-10 p-5 flex flex-col h-full justify-between">
        <div className="flex justify-between items-start">
          <h3 className="font-bold text-lg text-white leading-tight max-w-[80%]">
            {template.title}
          </h3>
          
          {template.badge && (
            <span 
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide
                ${template.badge.toLowerCase().includes('beta') 
                  ? 'bg-green-500 text-black' 
                  : 'bg-yellow-400 text-black'
                }`}
            >
              {template.badge}
            </span>
          )}
        </div>

        {/* Bottom Area */}
        <div className="mt-4 transform translate-y-2 opacity-90 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-300">
           {/* Description if needed, or just the CTA on hover */}
           {/* The screenshot shows some internal UI elements in the preview image, but also maybe a CTA button overlay on hover? 
               For now let's keep it clean. */}
           <p className="text-xs text-gray-300 mb-2">
             {template.description}
           </p>
           <div className="flex items-center text-xs text-gray-400 gap-1 group-hover:text-white">
             <span className="opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center gap-1">
               Use template <ArrowRight className="w-3 h-3" />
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
