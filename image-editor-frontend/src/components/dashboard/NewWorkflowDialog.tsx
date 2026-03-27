'use client'

import React from 'react';
import { Loader2, Sparkles, ArrowRight, Wand2, Eraser, Video, Image } from 'lucide-react';
import { GlowingEffect } from '@/components/ui/glowing-effect';

interface NewWorkflowDialogProps {
  open: boolean;
  newTask: string;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onTaskChange: (task: string) => void;
  onConfirm: () => void;
}

const EXAMPLE_TASKS = [
  {
    icon: Eraser,
    text: 'Create a 15-second UGC-style product ad for TikTok/Reels',
  },
  {
    icon: Wand2,
    text: 'Turn my script into a short vertical explainer video with captions',
  },
  {
    icon: Image,
    text: 'Add motion control and smooth camera moves to my static photos',
  },
  {
    icon: Video,
    text: 'Turn my portrait into an animated avatar clip for TikTok',
  },
];

export function NewWorkflowDialog({
  open,
  newTask,
  creating,
  onOpenChange,
  onTaskChange,
  onConfirm,
}: NewWorkflowDialogProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div 
        className="absolute inset-0 backdrop-blur-sm"
        style={{ background: 'var(--editor-overlay)' }}
        onClick={() => !creating && onOpenChange(false)}
      />
      
      {/* Modal */}
      <div 
        className="relative rounded-lg w-full max-w-2xl mx-4 overflow-hidden"
        style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
      >
        <GlowingEffect
          spread={34}
          proximity={88}
          inactiveZone={0.18}
          borderWidth={2}
          movementDuration={0.22}
        />
        <div className="relative z-10">
          {/* Header */}
          <div className="p-5 pb-4">
            <h2 className="text-lg font-medium mb-1" style={{ color: 'var(--editor-text-primary)' }}>Create New Workflow</h2>
            <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              Describe what you want to do with your media
            </p>
          </div>

          {/* Input */}
          <div className="px-6">
            <div className="relative">
              <textarea
                value={newTask}
                onChange={(e) => {
                  onTaskChange(e.target.value);
                  // Auto-resize
                  e.target.style.height = 'auto';
                  e.target.style.height = Math.min(e.target.scrollHeight, 200) + 'px';
                }}
                placeholder="e.g., Create a 15-second vertical UGC-style product ad for TikTok/Reels..."
                className="w-full rounded-xl px-4 py-4 focus:outline-none focus:ring-2 resize-none min-h-[100px] max-h-[200px] text-base"
                style={{ 
                  background: 'var(--editor-bg-tertiary)', 
                  border: '1px solid var(--editor-border)',
                  color: 'var(--editor-text-primary)',
                }}
                disabled={creating}
                autoFocus
                rows={3}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!creating && newTask.trim()) onConfirm();
                  }
                  if (e.key === 'Escape') {
                    onOpenChange(false);
                  }
                }}
              />
            </div>
          </div>

          {/* Example prompts */}
          <div className="p-5 pt-4">
            <div className="text-xs mb-3" style={{ color: 'var(--editor-text-muted)' }}>Examples:</div>
            <div className="grid grid-cols-2 gap-2">
              {EXAMPLE_TASKS.map((ex) => (
                <button
                  key={ex.text}
                  type="button"
                  onClick={() => onTaskChange(ex.text)}
                  className="flex items-center gap-2 text-left px-3 py-2.5 rounded-lg text-sm transition-colors"
                  style={{ 
                    background: 'var(--editor-bg-tertiary)', 
                    border: '1px solid var(--editor-border)',
                    color: 'var(--editor-text-muted)',
                  }}
                  disabled={creating}
                >
                  <ex.icon className="h-4 w-4 flex-shrink-0" style={{ color: 'var(--editor-text-muted)' }} />
                  <span className="line-clamp-2">{ex.text}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Footer */}
          <div 
            className="px-5 py-4 flex items-center justify-end gap-3"
            style={{ borderTop: '1px solid var(--editor-border)' }}
          >
            <button
              type="button"
              className="px-4 py-2 rounded-lg text-sm transition-colors"
              style={{ color: 'var(--editor-text-muted)' }}
              onClick={() => onOpenChange(false)}
              disabled={creating}
            >
              Cancel
            </button>
            <button
              type="button"
              className="px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 transition-colors"
              style={{
                background: creating || !newTask.trim() 
                  ? 'var(--editor-bg-tertiary)'
                  : 'var(--editor-text-primary)',
                color: creating || !newTask.trim() 
                  ? 'var(--editor-text-muted)'
                  : 'var(--editor-bg-primary)',
                cursor: creating || !newTask.trim() ? 'not-allowed' : 'pointer',
              }}
              onClick={onConfirm}
              disabled={creating || !newTask.trim()}
            >
              {creating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  Create
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
