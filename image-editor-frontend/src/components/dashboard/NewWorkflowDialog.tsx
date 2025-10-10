'use client'

import React from 'react';
import { Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Loader2 } from 'lucide-react';

interface NewWorkflowDialogProps {
  open: boolean;
  newTask: string;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onTaskChange: (task: string) => void;
  onConfirm: () => void;
}

const EXAMPLE_TASKS = [
  'Remove background from product photos',
  'Blur faces in video footage',
  'Add watermark to all images',
  'Crop videos to Instagram format',
];

export function NewWorkflowDialog({
  open,
  newTask,
  creating,
  onOpenChange,
  onTaskChange,
  onConfirm,
}: NewWorkflowDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogHeader>
        <DialogTitle>Start a new workflow</DialogTitle>
        <DialogDescription>
          Describe your media editing task. We will generate and save a workflow automatically.
        </DialogDescription>
      </DialogHeader>
      <DialogContent>
        <label htmlFor="new-workflow-task" className="block text-sm font-medium text-gray-700 dark:text-gray-300">
          Task description
        </label>
        <input
          id="new-workflow-task"
          type="text"
          value={newTask}
          onChange={(e) => onTaskChange(e.target.value)}
          placeholder="e.g. Remove backgrounds from product photos"
          className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
          disabled={creating}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!creating && newTask.trim()) onConfirm();
            }
          }}
        />
        <div className="text-xs text-gray-500 dark:text-gray-400">Examples:</div>
        <div className="grid grid-cols-2 gap-2">
          {EXAMPLE_TASKS.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => onTaskChange(ex)}
              className="text-left px-3 py-2 rounded-lg border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 text-sm"
              disabled={creating}
            >
              {ex}
            </button>
          ))}
        </div>
      </DialogContent>
      <DialogFooter>
        <button
          type="button"
          className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          onClick={() => onOpenChange(false)}
          disabled={creating}
        >
          Cancel
        </button>
        <button
          type="button"
          className={`px-4 py-2 rounded-lg text-white ${creating ? 'bg-indigo-400' : 'bg-indigo-600 hover:bg-indigo-700'} flex items-center justify-center gap-2`}
          onClick={onConfirm}
          disabled={creating || !newTask.trim()}
        >
          {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {creating ? 'Creating…' : 'Create workflow'}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
