import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { TemplateCard } from './TemplateCard';
import { listMarketplaceTemplates } from '@/services/templateService';
import { Template } from '@/types/workflow';

interface TemplateGridProps {
  title?: string;
  description?: string;
}

export const TemplateGrid = ({
  title = 'Discover creator workflows',
  description = 'Browse published creator workflows and discover what other creators are shipping on Midflow.',
}: TemplateGridProps) => {
  const router = useRouter();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const marketplace = await listMarketplaceTemplates().catch(() => [] as Template[]);
        if (mounted) {
          setTemplates([...(marketplace || [])]);
          setIsLoading(false);
        }
      } catch (e) {
        if (mounted) {
          console.error('Failed to load templates', e);
          setIsLoading(false);
        }
      }
    }
    load();
    return () => { mounted = false; };
  }, []);

  const handleTemplateCardClick = (template: Template) => {
    const templateId = template.marketplace_template_id || template.id;
    router.push(`/discover/${encodeURIComponent(templateId)}`);
  };

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mt-8">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-[220px] rounded-xl bg-white/5 animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <>
      <div>
        <div className="mb-5 sm:mb-6 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight" style={{ color: 'var(--editor-text-primary)' }}>
              {title}
            </h2>
            <p className="mt-2 text-sm sm:text-base max-w-2xl" style={{ color: 'var(--editor-text-muted)' }}>
              {description}
            </p>
          </div>
          <div className="text-xs uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
            Fresh creator picks
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {templates.map((template, idx) => (
            <TemplateCard
              key={template.marketplace_template_id || template.id}
              template={template}
              onClick={handleTemplateCardClick}
              isLoading={false}
              index={idx}
            />
          ))}
        </div>
      </div>
    </>
  );
};
