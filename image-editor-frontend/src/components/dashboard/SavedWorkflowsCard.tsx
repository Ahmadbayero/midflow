'use client'

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2, Play, RefreshCcw } from 'lucide-react';

interface SavedWorkflow {
  id: string;
  owner_id?: string | null;
  name: string;
  request?: string;
  steps?: any[];
  created_at: string;
}

interface SavedWorkflowsCardProps {
  savedWorkflows: SavedWorkflow[] | null;
  savedLoading: boolean;
  savedError: string | null;
  onRefresh: () => void;
  onOpenWorkflow: (workflowId: string) => void;
}

export function SavedWorkflowsCard({
  savedWorkflows,
  savedLoading,
  savedError,
  onRefresh,
  onOpenWorkflow,
}: SavedWorkflowsCardProps) {
  return (
    <Card className="md:col-span-2">
      <CardHeader>
        <CardTitle>Saved workflows</CardTitle>
        <CardDescription>Create, name and reuse common flows</CardDescription>
      </CardHeader>
      <CardContent>
        {savedError && (
          <div className="text-sm text-red-500 mb-2">{savedError}</div>
        )}
        {savedLoading ? (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="animate-spin" /> Loading workflows…
          </div>
        ) : savedWorkflows && savedWorkflows.length > 0 ? (
          <div className="divide-y divide-gray-200/60 dark:divide-gray-700/60">
            {savedWorkflows.map((wf) => (
              <div key={wf.id} className="py-3 flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium">
                    {wf.name || `Workflow ${typeof wf.id === 'string' ? wf.id.slice(0, 8) : '—'}`}
                  </div>
                  <div className="text-xs text-gray-500">
                    {new Date(wf.created_at).toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => onOpenWorkflow(wf.id)}
                  >
                    <Play className="mr-1" /> Open
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm text-gray-500">No saved workflows yet.</div>
        )}
        <div className="mt-3">
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={savedLoading}>
            {savedLoading ? <Loader2 className="animate-spin mr-2" /> : <RefreshCcw className="mr-2" />} Refresh
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
