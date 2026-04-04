'use client'

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthProvider';
import { createWorkflowFromTask } from '@/services/workflowActions';
import { QuotaModal } from '@/components/workflow/QuotaModal';
import { GlowingEffect } from '@/components/ui/glowing-effect';
import {
  Sparkles,
  ArrowRight,
  Wand2,
  Eraser,
  Video,
  Image
} from 'lucide-react';

export const TaskInputForm = () => {
  const router = useRouter();
  const { session } = useAuth();
  const [userTask, setUserTask] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false });
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const task = userTask.trim();
    if (!task || isSubmitting) return;

    setIsSubmitting(true);

    try {
      // If no session, redirect to auth
      if (!session) {
        const next = encodeURIComponent('/');
        router.push(`/auth?next=${next}`);
        setIsSubmitting(false);
        return;
      }

      // Create workflow then navigate
      const saved = await createWorkflowFromTask(task);
      router.push(`/workflows/${saved.id}`);
    } catch (error) {
      const msg = (error as Error)?.message || 'Could not create a new workflow.';
      const isCredits = /insufficient credits/i.test(msg) || /forbidden/i.test(msg) || /403/.test(msg);
      if (isCredits) {
        // Avoid noisy stack trace: show modal and do not log the Error object
        setQuotaModal({
          visible: true,
          title: 'Out of credits',
          message: msg || 'Insufficient credits. Upgrade to continue.',
          showSignIn: !session,
          showBuy: !!session,
        });
      } else if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/');
        router.push(`/auth?next=${next}`);
      } else {
        // Log concise message only to avoid full stack trace in console
        console.error('Error creating workflow:', msg);
        alert(msg);
      }
      setIsSubmitting(false);
    }
  };

  const onGuestTrialClick = () => {
    const task = userTask.trim();
    if (task) {
      try {
        localStorage.setItem('pending_task_request', task);
      } catch {}
    }
    const next = encodeURIComponent('/');
    router.push(`/auth?next=${next}`);
  };

  const applyExamplePrompt = (text: string) => {
    setUserTask(text);

    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 120) + 'px';
        textarea.focus();
      });
    }
  };

  const examplePrompts = [
    { icon: Video, text: 'Turn my product photos into a TikTok-style video' },
    { icon: Wand2, text: 'Create a talking-head video from my portrait and voiceover audio' },
    { icon: Eraser, text: 'Remove backgrounds, upscale my images, and export clean product shots' },
    { icon: Image, text: 'Generate consistent social media visuals for my brand' },
    { icon: Wand2, text: 'I want to clone an Image or video scene' },
  ];

  return (
    <>
    <div className="w-full max-w-3xl mx-auto">
      <form onSubmit={handleSubmit} className="relative">
        <div 
          className="relative rounded-xl overflow-hidden"
          style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
        >
          <GlowingEffect
            spread={34}
            proximity={78}
            inactiveZone={0.14}
            borderWidth={2}
            movementDuration={0.22}
          />
          <div className="flex items-center p-4">
            <textarea
              ref={textareaRef}
              value={userTask}
              onChange={(e) => {
                setUserTask(e.target.value);
                // Auto-resize
                e.target.style.height = 'auto';
                e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';
              }}
              placeholder="Tell me what you want to create in details"
              className="flex-1 bg-transparent text-lg focus:outline-none resize-none min-h-[28px] max-h-[120px]"
              style={{ color: 'var(--editor-text-primary)' }}
              autoComplete="off"
              disabled={isSubmitting}
              rows={1}
            />
            {session ? (
              <button
                type="submit"
                className="ml-4 px-5 py-2.5 rounded-lg font-medium transition-colors flex items-center gap-2 shrink-0"
                style={{
                  background: userTask.trim() && !isSubmitting 
                    ? 'var(--editor-accent)'
                    : 'var(--editor-bg-tertiary)',
                  color: userTask.trim() && !isSubmitting ? 'var(--editor-accent-text)' : 'var(--editor-text-muted)',
                  cursor: !userTask.trim() || isSubmitting ? 'not-allowed' : 'pointer',
                }}
                disabled={!userTask.trim() || isSubmitting}
              >
                {isSubmitting ? (
                  <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                ) : (
                  <>
                    <span>Create</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={onGuestTrialClick}
                className="ml-4 px-5 py-2.5 rounded-lg font-medium transition-colors shrink-0"
                style={{
                  background: 'var(--editor-accent)',
                  color: 'var(--editor-accent-text)',
                }}
              >
                Start for free
              </button>
            )}
          </div>
        </div>
      </form>

      <div className="mt-5 flex flex-wrap justify-center gap-2.5 px-2">
        {examplePrompts.map((prompt) => (
          <button
            key={prompt.text}
            type="button"
            onClick={() => applyExamplePrompt(prompt.text)}
            className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm transition-colors hover:brightness-110 whitespace-nowrap"
            style={{
              background: 'var(--editor-bg-secondary)',
              border: '1px solid var(--editor-border)',
              color: 'var(--editor-text-secondary)',
            }}
          >
            <prompt.icon className="h-4 w-4 shrink-0" style={{ color: 'var(--editor-accent)' }} />
            <span>{prompt.text}</span>
          </button>
        ))}
      </div>
      
      {/* Example prompts
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {examplePrompts.map((prompt, index) => (
          <button
            key={index}
            onClick={() => setUserTask(prompt.text)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-md text-sm transition-colors"
            style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-muted)' }}
          >
            <prompt.icon className="w-3.5 h-3.5" style={{ color: 'var(--editor-text-muted)' }} />
            <span>{prompt.text}</span>
          </button>
        ))}
      </div> */}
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
    </>
  );
};
