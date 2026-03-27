'use client'

import React from 'react';
import { Loader2, Play, CheckCircle2, XCircle, Clock } from 'lucide-react';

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

const statusConfig: Record<string, { icon: React.ElementType; color: string; bg: string }> = {
  completed: { icon: CheckCircle2, color: 'text-green-400', bg: 'bg-green-500/10' },
  success: { icon: CheckCircle2, color: 'text-green-400', bg: 'bg-green-500/10' },
  failed: { icon: XCircle, color: 'text-red-400', bg: 'bg-red-500/10' },
  error: { icon: XCircle, color: 'text-red-400', bg: 'bg-red-500/10' },
  running: { icon: Loader2, color: 'text-blue-400', bg: 'bg-blue-500/10' },
  pending: { icon: Clock, color: 'text-yellow-400', bg: 'bg-yellow-500/10' },
};

export function RecentRunsCard({
  runs,
  loading,
  error,
}: RecentRunsCardProps) {
  if (error) {
    return <div className="text-sm text-red-400">{error}</div>;
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-400">
        <Loader2 className="animate-spin h-4 w-4" /> Loading runs…
      </div>
    );
  }

  if (!runs || runs.length === 0) {
    return (
      <div className="bg-white/[0.02] backdrop-blur-sm rounded-xl border border-white/[0.05] p-8 text-center">
        <p className="text-gray-500">No runs yet.</p>
        <p className="text-gray-600 text-sm mt-1">Start a workflow to see your run history</p>
      </div>
    );
  }

  return (
    <div className="grid gap-2">
      {runs.slice(0, 10).map((run) => {
        const status = statusConfig[run.status.toLowerCase()] || statusConfig.pending;
        const StatusIcon = status.icon;
        const isRunning = run.status.toLowerCase() === 'running';
        
        return (
          <div 
            key={run.id} 
            className="bg-white/[0.03] backdrop-blur-sm rounded-lg border border-white/[0.06] px-4 py-3 flex items-center justify-between hover:bg-white/[0.05] hover:border-white/10 transition-all"
          >
            <div className="flex items-center gap-3">
              <div className={`p-1.5 rounded-lg ${status.bg}`}>
                <StatusIcon className={`h-4 w-4 ${status.color} ${isRunning ? 'animate-spin' : ''}`} />
              </div>
              <div>
                <div className="text-sm text-white">
                  Run {typeof run.id === 'string' ? run.id.slice(0, 8) : '—'}
                </div>
                <div className="text-xs text-gray-500">
                  {new Date(run.created_at).toLocaleDateString()} · {new Date(run.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className={`text-xs px-2.5 py-1 rounded-full ${status.bg} ${status.color}`}>
                {run.status}
              </span>
              {run.workflow_id && (
                <button className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/10 transition-colors">
                  <Play className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
