'use client'

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loader2, Play } from 'lucide-react';

interface Run {
  id: string | null;
  workflow_id?: string | null;
  status: string;
  created_at: string;
}

interface RecentRunsCardProps {
  runs: Run[] | null;
  loading: boolean;
  error: string | null;
}

export function RecentRunsCard({
  runs,
  loading,
  error,
}: RecentRunsCardProps) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent runs</CardTitle>
        <CardDescription>Track status and open results</CardDescription>
      </CardHeader>
      <CardContent>
        {error && (
          <div className="text-sm text-red-500 mb-3">{error}</div>
        )}
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <Loader2 className="animate-spin" /> Loading runs…
          </div>
        ) : runs && runs.length > 0 ? (
          <div className="divide-y divide-gray-200/60 dark:divide-gray-700/60">
            {runs.map((run) => (
              <div key={run.id} className="py-3 flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium">
                    Run {typeof run.id === 'string' ? run.id.slice(0, 8) : '—'}
                  </div>
                  <div className="text-xs text-gray-500">
                    Workflow: {typeof run.workflow_id === 'string' ? run.workflow_id.slice(0, 8) : '—'} · {new Date(run.created_at).toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-xs rounded-full px-2 py-1 border bg-gray-100 dark:bg-gray-800">
                    {run.status}
                  </span>
                  <Button variant="ghost" size="sm">
                    <Play className="mr-1" /> Open
                  </Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-sm text-gray-500">
            No runs yet. Start a new workflow to see progress here.
          </div>
        )}
      </CardContent>
    </Card>
  );
}
