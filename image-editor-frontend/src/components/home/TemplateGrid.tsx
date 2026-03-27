import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { TemplateCard } from './TemplateCard';
import { listTemplates } from '@/services/templateService';
import { createWorkflowFromTemplate, createWorkflowFromTemplateVariation } from '@/services/workflowActions';
import { Template, TemplateVariation } from '@/types/workflow';
import { useAuth } from '@/context/AuthProvider';
import { QuotaModal } from '@/components/workflow/QuotaModal';
import { GlowingEffect } from '@/components/ui/glowing-effect';

export const TemplateGrid = () => {
  const router = useRouter();
  const { session } = useAuth();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false });
  const [activeTemplate, setActiveTemplate] = useState<Template | null>(null);
  const [creatingVariationId, setCreatingVariationId] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const data = await listTemplates();
        if (mounted) {
          setTemplates(data);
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

  // Resolve preview media URLs (API-based static paths or absolute URLs)
  const resolvePreviewUrl = (p?: string | null): string => {
    if (!p) return '';
    try {
      const url = String(p);
      if (url.startsWith('http://') || url.startsWith('https://')) return url;
      const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
      if (url.startsWith('/')) return `${API_BASE}${url}`;
      return `${API_BASE}/${url}`;
    } catch {
      return '';
    }
  };

  const handleTemplateCardClick = (template: Template) => {
    if (creatingId) return;
    // If this template has curated variations, open the overlay instead of
    // immediately creating a workflow.
    if (Array.isArray(template.variations) && template.variations.length > 0) {
      setActiveTemplate(template);
      return;
    }
    // Fallback: behave like before and create a workflow directly.
    void handleCreateFromTemplate(template);
  };

  const ensureSession = async (): Promise<boolean> => {
    if (session) return true;
    const next = encodeURIComponent('/');
    router.push(`/auth?next=${next}`);
    return false;
  };

  const handleCreateFromTemplate = async (template: Template) => {
    if (creatingId) return;
    setCreatingId(template.id);
    setError(null);

    try {
      const ok = await ensureSession();
      if (!ok) return;

      const saved = await createWorkflowFromTemplate(template.id);
      router.push(`/workflows/${saved.id}`);
    } catch (err: any) {
      console.error('Failed to create workflow from template:', err);
      const msg = err?.message || 'Failed to create workflow.';

      const isCredits = /insufficient credits/i.test(msg) || /forbidden/i.test(msg) || /403/.test(msg);
      if (isCredits) {
        setQuotaModal({
          visible: true,
          title: 'Out of credits',
          message: msg || 'Insufficient credits. Upgrade to continue.',
          showSignIn: !session,
          showBuy: !!session,
        });
      } else {
        alert(msg);
      }
    } finally {
      setCreatingId(null);
    }
  };

  const handleCreateFromVariation = async (template: Template, variation: TemplateVariation) => {
    if (creatingId || creatingVariationId) return;
    setCreatingId(template.id);
    setCreatingVariationId(variation.id);
    setError(null);

    try {
      const ok = await ensureSession();
      if (!ok) return;

      const saved = await createWorkflowFromTemplateVariation(template.id, variation);
      setActiveTemplate(null);
      router.push(`/workflows/${saved.id}`);
    } catch (err: any) {
      console.error('Failed to create workflow from template variation:', err);
      const msg = err?.message || 'Failed to create workflow.';

      const isCredits = /insufficient credits/i.test(msg) || /forbidden/i.test(msg) || /403/.test(msg);
      if (isCredits) {
        setQuotaModal({
          visible: true,
          title: 'Out of credits',
          message: msg || 'Insufficient credits. Upgrade to continue.',
          showSignIn: !session,
          showBuy: !!session,
        });
      } else {
        alert(msg);
      }
    } finally {
      setCreatingId(null);
      setCreatingVariationId(null);
    }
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
      <div className="mt-20">
        {/* <h2 className="text-xl font-bold mb-4" style={{ color: 'var(--editor-text-primary)' }}>
          Create From Templates
        </h2> */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {templates.map((template, idx) => (
            <TemplateCard
              key={template.id}
              template={template}
              onClick={handleTemplateCardClick}
              isLoading={creatingId === template.id}
              index={idx}
            />
          ))}
        </div>
      </div>

      <QuotaModal
        visible={quotaModal.visible}
        title={quotaModal.title}
        message={quotaModal.message}
        showSignIn={quotaModal.showSignIn}
        showBuy={quotaModal.showBuy}
        onClose={() => setQuotaModal(m => ({ ...m, visible: false }))}
        onSignIn={quotaModal.showSignIn ? () => {
          setQuotaModal(m => ({ ...m, visible: false }));
          const next = encodeURIComponent('/');
          router.push(`/auth?next=${next}`);
        } : undefined}
        onBuy={quotaModal.showBuy ? () => {
          setQuotaModal(m => ({ ...m, visible: false }));
          router.push('/dashboard?purchase=credits');
        } : undefined}
      />

      {/* Variations overlay */}
      {activeTemplate && Array.isArray(activeTemplate.variations) && activeTemplate.variations.length > 0 && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80"
          onClick={() => setActiveTemplate(null)}
        >
          <div
            className="relative w-full max-w-5xl mx-4 rounded-2xl shadow-xl max-h-[95vh] flex flex-col overflow-hidden"
            style={{ background: 'var(--editor-bg-primary)', border: '1px solid var(--editor-border)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <GlowingEffect
              spread={34}
              proximity={90}
              inactiveZone={0.2}
              borderWidth={2}
              movementDuration={0.22}
            />
            <button
              type="button"
              onClick={() => setActiveTemplate(null)}
              className="absolute top-3 right-3 p-2 rounded-full text-xs"
              style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}
            >
              ✕
            </button>

            <div className="p-6 md:p-8 flex-1 overflow-y-auto">
              <h3 className="text-lg md:text-xl font-bold mb-2" style={{ color: 'var(--editor-text-primary)' }}>
                {activeTemplate.title}
              </h3>
              <p className="text-sm mb-6" style={{ color: 'var(--editor-text-muted)' }}>
                Pick an example to recreate. Each variation will open a workflow with all steps and prompts preconfigured so you can tweak and run.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                {activeTemplate.variations.slice(0, 3).map((variation) => {
                  const isCreating = creatingVariationId === variation.id;
                  const previewUrl = resolvePreviewUrl(variation.preview_video_url);
                  return (
                    <div
                      key={variation.id}
                      className="relative flex flex-col rounded-xl overflow-hidden border"
                      style={{ borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)' }}
                    >
                      <GlowingEffect
                        spread={30}
                        proximity={74}
                        inactiveZone={0.16}
                        borderWidth={2}
                        movementDuration={0.2}
                      />
                      <div className="relative w-full" style={{ paddingBottom: '150%' }}>
                        {previewUrl ? (
                          <video
                            src={previewUrl}
                            className="absolute inset-0 w-full h-full object-cover"
                            playsInline
                            muted
                            loop
                            autoPlay
                          />
                        ) : (
                          <div className="absolute inset-0 flex items-center justify-center text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                            Preview coming soon
                          </div>
                        )}
                      </div>
                      <div className="p-4 flex flex-col gap-3 flex-1">
                        <div className="flex-1">
                          <h4 className="font-semibold text-sm mb-1" style={{ color: 'var(--editor-text-primary)' }}>
                            {variation.title}
                          </h4>
                          <p className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                            {variation.description}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={!!creatingId}
                          onClick={() => handleCreateFromVariation(activeTemplate, variation)}
                          className="mt-2 w-full text-sm font-semibold py-2 rounded-lg transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                          style={{
                            background: 'var(--editor-accent)',
                            color: 'var(--editor-accent-text)',
                          }}
                        >
                          {isCreating ? 'Creating…' : 'Recreate'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
