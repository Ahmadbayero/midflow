'use client'

import React, { useEffect } from 'react';
import Header from '@/components/Header';
import { resetAppState } from '@/utils/stateReset';
import { TaskInputForm } from '@/components/home/TaskInputForm';
import {
  Sparkles,
  Image,
  Wand2,
  Scissors
} from 'lucide-react';

const HomePage = () => {
  // Clear stale workflow/editor state on landing
  useEffect(() => {
    try { resetAppState(); } catch {}
  }, []);

  const handleReset = () => {
    // Centralized reset for Header's onReset
    resetAppState();
  };
  
  return (
    <main className="min-h-screen flex flex-col bg-gray-900">
      <Header onReset={handleReset} />
      
      <div className="flex-1 flex flex-col justify-center py-12">
        <div className="container mx-auto px-4 max-w-5xl">
          {/* Hero Section - Minimal and Centered */}
          <div className="text-center mb-12">
            <div className="inline-flex items-center justify-center w-16 h-16 mb-6 bg-gray-800 rounded-2xl shadow-lg">
              <Sparkles className="w-8 h-8 text-gray-200" />
            </div>
            
            <h1 className="text-4xl md:text-5xl font-bold text-white mb-4">
              Build AI Media Workflows
            </h1>
            
            <p className="text-lg md:text-xl text-gray-400 max-w-2xl mx-auto">
              Create image and video editing pipelines with AI. Combine models, automate steps, and bring your ideas to life with mediaFlow.
            </p>
          </div>
          
          {/* Main Input Section */}
          <TaskInputForm />
          
          {/* Simple feature grid */}
          <div className="mt-20 grid md:grid-cols-3 gap-6 max-w-4xl mx-auto">
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-gray-800 rounded-xl">
                <Wand2 className="w-6 h-6 text-gray-300" />
              </div>
              <h3 className="font-semibold text-white mb-2">Visual Workflow Builder</h3>
              <p className="text-sm text-gray-400">
                Describe your goal or drag steps. mediaFlow plans and wires the right tools.
              </p>
            </div>
            
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-gray-800 rounded-xl">
                <Image className="w-6 h-6 text-gray-300" />
              </div>
              <h3 className="font-semibold text-white mb-2">Images and Video</h3>
              <p className="text-sm text-gray-400">
                Mix image and video models in one pipeline. Batch-ready and scalable.
              </p>
            </div>
            
            <div className="text-center p-6">
              <div className="inline-flex items-center justify-center w-12 h-12 mb-4 bg-gray-800 rounded-xl">
                <Scissors className="w-6 h-6 text-gray-300" />
              </div>
              <h3 className="font-semibold text-white mb-2">Composable AI Models</h3>
              <p className="text-sm text-gray-400">
                Choose providers and models per step with previews and fine-grained controls.
              </p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
};

export default HomePage;
