'use client'

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/context/AuthProvider';
import { supabase } from '@/lib/supabaseClient';
import { useSelectionStore, useMediaStore, useWorkflowStore } from '@/stores'; // Reset stores on landing
import { generateWorkflow, saveWorkflow } from '@/services/workflowService';
import { 
  Sparkles,
  ArrowRight,
  Image,
  Video,
  Wand2,
  Scissors
} from 'lucide-react';

const TaskInputForm = () => {
  const router = useRouter();
  const { session, signInAnonymously } = useAuth();
  const [userTask, setUserTask] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [guestTrialUsed, setGuestTrialUsed] = useState(false)

  useEffect(() => {
    if (typeof window !== 'undefined') {
      try { setGuestTrialUsed(localStorage.getItem('guest_trial_used') === '1') } catch {}
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const task = userTask.trim();
    if (!task || isSubmitting) return;

    setIsSubmitting(true);

    try {
      // If no session, attempt anonymous sign-in once; otherwise redirect to auth
      if (!session) {
        if (!guestTrialUsed) {
          const res = await signInAnonymously()
          if (res?.error) {
            alert(res.error)
            setIsSubmitting(false)
            return
          }
          try { localStorage.setItem('guest_trial_used', '1') } catch {}
          setGuestTrialUsed(true)
        } else {
          const next = encodeURIComponent('/')
          router.push(`/auth?next=${next}`)
          setIsSubmitting(false)
          return
        }
      }

      // 1) Generate steps first
      const gen = await generateWorkflow(task);
      if (!gen.success || !gen.steps || gen.steps.length === 0) {
        throw new Error(gen.error || gen.message || 'Failed to generate workflow steps');
      }

      // 2) Save workflow with steps and structured request; requires authenticated owner
      // Defer uploads until explicit save in editor
      const saved = await saveWorkflow({
        name: task,
        request: { user_request: task, refinement_requests: [] },
        steps: gen.steps,
        graph_spec: (gen as any).graph_spec || {},
        perform_uploads: false,
      });
      if (!saved?.id) {
        throw new Error('Failed to save workflow');
      }

      // 3) Navigate to workflow detail page
      router.push(`/workflows/${saved.id}`);
    } catch (error) {
      console.error('Error creating workflow:', error);
      const msg = (error as Error)?.message || 'Could not create a new workflow.';
      // Redirect to auth page when saving requires login
      if (/Authentication required/i.test(msg) || /401/.test(msg)) {
        const next = encodeURIComponent('/')
        router.push(`/auth?next=${next}`)
      } else {
        alert(msg);
      }
      setIsSubmitting(false); // Re-enable submission on error
    }
  };

  const onGuestTrialClick = async () => {
    if (guestTrialUsed) {
      const next = encodeURIComponent('/')
      router.push(`/auth?next=${next}`)
      return
    }
    const res = await signInAnonymously()
    if (res?.error) {
      alert(res.error)
      return
    }
    try { localStorage.setItem('guest_trial_used', '1') } catch {}
    setGuestTrialUsed(true)
  }

  const examplePrompts = [
    { icon: Image, text: "Remove background from product photos" },
    { icon: Video, text: "Blur faces in video footage" },
    { icon: Wand2, text: "Add watermark to all images" },
    { icon: Scissors, text: "Crop videos to Instagram format" },
  ];

  return (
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
  );
};

const HomePage = () => {
  // Clear stale workflow/editor state on landing
  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        ['userTask', 'generatedWorkflow', 'stepUploadedMediaFiles', 'activeMedia'].forEach(k => localStorage.removeItem(k));
      }
      useWorkflowStore.getState().clearWorkflow();
      useSelectionStore.getState().clearAllSelections();
      useMediaStore.getState().clearMedia();
    } catch {}
  }, []);

  const handleReset = () => {
    // Reset stores (kept for Header's onReset prop)
    useSelectionStore.getState().clearAllSelections();
    useMediaStore.getState().clearMedia();
    localStorage.removeItem('generatedWorkflow');
  };
  
  return (
    <main className="min-h-screen flex flex-col bg-gray-50 dark:bg-gray-900">
      <Header onReset={handleReset} />
      
      <div className="flex-1 flex flex-col justify-center py-12">
        <div className="container mx-auto px-4 max-w-5xl">
          {/* Hero Section - Minimal and Centered */}
          <div className="text-center mb-12">
            <div className="inline-flex items-center justify-center w-16 h-16 mb-6 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-2xl shadow-lg">
              <Sparkles className="w-8 h-8 text-white" />
            </div>
            
            <h1 className="text-4xl md:text-5xl font-bold text-gray-900 dark:text-white mb-4">
              AI Media Editor
            </h1>
            
            <p className="text-lg md:text-xl text-gray-600 dark:text-gray-400 max-w-2xl mx-auto">
              Describe any media editing task in plain English. We'll create and execute the perfect workflow.
            </p>
          </div>
          
          {/* Main Input Section */}
          <TaskInputForm />
          
          {/* Simple feature grid */}
          <div className="mt-20 grid md:grid-cols-3 gap-6 max-w-4xl mx-auto">
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-indigo-100 dark:bg-indigo-900/50 rounded-xl">
                <Wand2 className="w-6 h-6 text-indigo-600 dark:text-indigo-400" />
              </div>
              <h3 className="font-semibold text-gray-900 dark:text-white mb-2">AI-Powered</h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Natural language understanding creates custom workflows instantly
              </p>
            </div>
            
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-purple-100 dark:bg-purple-900/50 rounded-xl">
                <Image className="w-6 h-6 text-purple-600 dark:text-purple-400" />
              </div>
              <h3 className="font-semibold text-gray-900 dark:text-white mb-2">Any Media Type</h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Works with images and videos, batch processing supported
              </p>
            </div>
            
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-green-100 dark:bg-green-900/50 rounded-xl">
                <Scissors className="w-6 h-6 text-green-600 dark:text-green-400" />
              </div>
              <h3 className="font-semibold text-gray-900 dark:text-white mb-2">Smart Editing</h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Advanced segmentation, detection, and automated processing
              </p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

export default HomePage;
