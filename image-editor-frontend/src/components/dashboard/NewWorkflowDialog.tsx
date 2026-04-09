'use client'

import React from 'react';
import { Loader2, ArrowRight } from 'lucide-react';
import { GlowingEffect } from '@/components/ui/glowing-effect';

interface NewWorkflowDialogProps {
  open: boolean;
  newTask: string;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onTaskChange: (task: string) => void;
  onConfirm: () => void;
}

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
              Tell me what you want to create in details so our prompts agent can help you get started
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
                placeholder="Describe your project in detail. For example: 
I want to create a 30-60 seconds documentary-style video about the evolution of telecommunication, starting from early acoustic telephones, through Alexander Graham Bell’s first electrical telephone, the rise of switchboards and rotary landlines, and ending with modern fiber‑optic networks, smartphones, and cellular towers. 
Please include a clear narrative arc, suggested visuals or scenes for each era, and a calm, informative voiceover script suitable for a general audience."
                className="w-full rounded-xl px-4 py-4 focus:outline-none focus:ring-2 resize-none min-h-[100px] max-h-[200px] text-base"
                style={{ 
                  background: 'var(--editor-bg-tertiary)', 
                  border: '1px solid var(--editor-border)',
                  color: 'var(--editor-text-primary)',
                }}
                disabled={creating}
                autoFocus
                rows={10}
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
