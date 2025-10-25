'use client'

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthProvider';
import { createWorkflowFromTask } from '@/services/workflowActions';
import { QuotaModal } from '@/components/workflow/QuotaModal';
import {
  Sparkles,
  ArrowRight,
  Image,
  Video,
  Wand2,
  Scissors
} from 'lucide-react';

export const TaskInputForm = () => {
  const router = useRouter();
  const { session, signInAnonymously } = useAuth();
  const [userTask, setUserTask] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [guestTrialUsed, setGuestTrialUsed] = useState(false);
  const [quotaModal, setQuotaModal] = useState<{ visible: boolean; title: string; message: string; showSignIn: boolean; showBuy: boolean }>({ visible: false, title: '', message: '', showSignIn: false, showBuy: false });

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try {
        setGuestTrialUsed(localStorage.getItem('guest_trial_used') === '1');
      } catch {}
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const task = userTask.trim();
    if (!task || isSubmitting) return;

    setIsSubmitting(true);

    try {
      // If no session, attempt anonymous sign-in once; otherwise redirect to auth
      if (!session) {
        if (!guestTrialUsed) {
          const res = await signInAnonymously();
          if (res?.error) {
            alert(res.error);
            setIsSubmitting(false);
            return;
          }
          try {
            localStorage.setItem('guest_trial_used', '1');
          } catch {}
          setGuestTrialUsed(true);
        } else {
          const next = encodeURIComponent('/');
          router.push(`/auth?next=${next}`);
          setIsSubmitting(false);
          return;
        }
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

  const onGuestTrialClick = async () => {
    if (guestTrialUsed) {
      const next = encodeURIComponent('/');
      router.push(`/auth?next=${next}`);
      return;
    }
    const res = await signInAnonymously();
    if (res?.error) {
      alert(res.error);
      return;
    }
    try {
      localStorage.setItem('guest_trial_used', '1');
    } catch {}
    setGuestTrialUsed(true);
  };

  const examplePrompts = [
    { icon: Image, text: "Remove background from product photos" },
    { icon: Video, text: "Blur faces in video footage" },
    { icon: Wand2, text: "Add watermark to all images" },
    { icon: Scissors, text: "Crop videos to Instagram format" },
  ];

  return (
    <>
    <div className="w-full max-w-3xl mx-auto">
      <form onSubmit={handleSubmit} className="relative">
        <div className="relative bg-white dark:bg-gray-800 rounded-2xl shadow-xl border border-gray-200 dark:border-gray-700">
          <div className="flex items-center p-4 md:p-6">
            <Sparkles className="w-6 h-6 text-indigo-500 mr-3 flex-shrink-0" />
            <input
              type="text"
              value={userTask}
              onChange={(e) => setUserTask(e.target.value)}
              placeholder="Describe what you want to do with your media..."
              className="flex-1 bg-transparent text-lg md:text-xl text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-gray-500 focus:outline-none"
              autoComplete="off"
              disabled={isSubmitting}
            />
            {session ? (
              <button
                type="submit"
                className={`ml-3 p-3 rounded-xl transition-all duration-200 ${
                  userTask.trim() && !isSubmitting
                    ? 'bg-indigo-500 hover:bg-indigo-600 text-white shadow-lg hover:shadow-xl'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-400 cursor-not-allowed'
                }`}
                disabled={!userTask.trim() || isSubmitting}
              >
                {isSubmitting ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                ) : (
                  <ArrowRight className="w-5 h-5" />
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={onGuestTrialClick}
                className={`ml-3 px-4 py-2 rounded-lg text-sm font-medium transition-colors
                  ${guestTrialUsed
                    ? 'bg-gray-200 dark:bg-gray-700 text-gray-500 hover:bg-gray-200 cursor-pointer'
                    : 'bg-emerald-500 hover:bg-emerald-600 text-white'}
                `}
              >
                {guestTrialUsed ? 'Guest trial used — Sign in to continue' : 'Try for free'}
              </button>
            )}
          </div>
        </div>
      </form>
      
      {/* Example prompts */}
      <div className="mt-8 grid grid-cols-2 md:grid-cols-4 gap-3">
        {examplePrompts.map((prompt, index) => (
          <button
            key={index}
            onClick={() => setUserTask(prompt.text)}
            className="group flex items-center gap-2 p-3 bg-gray-50 dark:bg-gray-800 rounded-xl hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-left"
          >
            <prompt.icon className="w-4 h-4 text-gray-400 group-hover:text-indigo-500 flex-shrink-0" />
            <span className="text-sm text-gray-600 dark:text-gray-400 group-hover:text-gray-900 dark:group-hover:text-white">
              {prompt.text}
            </span>
          </button>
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
    </>
  );
};
