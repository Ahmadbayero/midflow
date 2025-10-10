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
};

export default HomePage;
