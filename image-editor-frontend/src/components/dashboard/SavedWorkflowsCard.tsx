'use client'

import React from 'react';
import { Loader2, Trash2, Pencil, Check, X, Share2, Globe, EyeOff } from 'lucide-react';
import { GlowingEffect } from '@/components/ui/glowing-effect';
import type { WorkflowRequestPayload } from '@/types/workflow';

interface SavedWorkflow {
  id: string;
  owner_id?: string | null;
  name: string;
  request?: string | WorkflowRequestPayload;
  steps?: any[];
  preview?: any;
  created_at: string;
}

interface Run {
  id: string | null;
  workflow_id?: string | null;
  status: string;
  created_at: string;
}

interface SavedWorkflowsCardProps {
  savedWorkflows: SavedWorkflow[] | null;
  savedLoading: boolean;
  savedError: string | null;
  runs?: Run[] | null;
  onOpenWorkflow: (workflowId: string) => void;
  onDeleteWorkflow?: (workflowId: string) => Promise<void>;
  onRenameWorkflow?: (workflowId: string, newName: string) => Promise<void>;
  onShareWorkflow?: (workflowId: string) => Promise<void>;
  publishStateByWorkflowId?: Record<string, { templateId?: string; status?: string | null; isPublished: boolean }>;
  onTogglePublish?: (workflowId: string) => Promise<void>;
  publishingWorkflowId?: string | null;
}

const WORKFLOW_PREVIEW_CACHE_KEY = 'workflowPreviewCache.v1';

export function SavedWorkflowsCard({
  savedWorkflows,
  savedLoading,
  savedError,
  runs,
  onOpenWorkflow,
  onDeleteWorkflow,
  onRenameWorkflow,
  onShareWorkflow,
  publishStateByWorkflowId,
  onTogglePublish,
  publishingWorkflowId,
}: SavedWorkflowsCardProps) {
  // Build a set of workflow IDs that have running tasks
  const runningWorkflowIds = React.useMemo(() => {
    const ids = new Set<string>();
    if (runs) {
      for (const run of runs) {
        if (run.workflow_id && run.status === 'running') {
          ids.add(run.workflow_id);
        }
      }
    }
    return ids;
  }, [runs]);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editName, setEditName] = React.useState<string>('');
  const [renaming, setRenaming] = React.useState(false);
  const [showAll, setShowAll] = React.useState(false);
  const [brokenPreviewById, setBrokenPreviewById] = React.useState<Record<string, Record<string, true>>>({});
  const [cachedPreviewById, setCachedPreviewById] = React.useState<Record<string, any>>({});
  const [sharingId, setSharingId] = React.useState<string | null>(null);
  const [sharedId, setSharedId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const readCache = () => {
      try {
        const raw = window.localStorage.getItem(WORKFLOW_PREVIEW_CACHE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          setCachedPreviewById(parsed);
        }
      } catch {}
    };

    readCache();
    const onFocus = () => readCache();
    const onVisibility = () => {
      try {
        if (document.visibilityState === 'visible') readCache();
      } catch {}
    };
    const onStorage = (e: StorageEvent) => {
      if (e && e.key === WORKFLOW_PREVIEW_CACHE_KEY) readCache();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const handleDelete = async (wfId: string, wfName: string) => {
    if (!onDeleteWorkflow) return;
    if (!confirm(`Are you sure you want to delete "${wfName}"? This cannot be undone.`)) return;
    
    setDeletingId(wfId);
    try {
      await onDeleteWorkflow(wfId);
    } finally {
      setDeletingId(null);
    }
  };

  const startEditing = (wf: SavedWorkflow) => {
    setEditingId(wf.id);
    setEditName(wf.name);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditName('');
  };

  const handleRename = async (wfId: string) => {
    if (!onRenameWorkflow || !editName.trim()) return;
    setRenaming(true);
    try {
      await onRenameWorkflow(wfId, editName.trim());
      setEditingId(null);
      setEditName('');
    } finally {
      setRenaming(false);
    }
  };

  const handleShare = async (wfId: string) => {
    if (!onShareWorkflow) return;
    setSharingId(wfId);
    try {
      await onShareWorkflow(wfId);
      setSharedId(wfId);
      window.setTimeout(() => {
        setSharedId(current => (current === wfId ? null : current));
      }, 2500);
    } catch (error: any) {
      if (typeof window !== 'undefined') {
        window.alert(error?.message || 'Failed to create share link');
      }
    } finally {
      setSharingId(current => (current === wfId ? null : current));
    }
  };
  const isRecreatedWorkflow = (wf: SavedWorkflow): boolean => {
    if (!wf.request || typeof wf.request === 'string') return false;
    return (wf.request as WorkflowRequestPayload).marketplace_origin === 'published_template';
  };

  const sortedWorkflows = React.useMemo(() => {
    if (!savedWorkflows || savedWorkflows.length === 0) return [] as SavedWorkflow[];
    return [...savedWorkflows].sort((a, b) => {
      const aTime = a.created_at ? new Date(a.created_at).getTime() : 0;
      const bTime = b.created_at ? new Date(b.created_at).getTime() : 0;
      return bTime - aTime;
    });
  }, [savedWorkflows]);

  const INITIAL_VISIBLE = 8;
  const visibleWorkflows = showAll ? sortedWorkflows : sortedWorkflows.slice(0, INITIAL_VISIBLE);
  const hiddenCount = sortedWorkflows.length - visibleWorkflows.length;

  const apiBase = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';
  const supabaseBase = process.env.NEXT_PUBLIC_SUPABASE_URL || '';

  const buildSupabasePublicUrlFromRef = (ref: any): string => {
    try {
      if (!supabaseBase) return '';
      const bucket = String(ref?.bucket || '').trim();
      const keyRaw = String(ref?.key || '').trim();
      if (!bucket || !keyRaw) return '';

      const base = supabaseBase.replace(/\/$/, '');
      const encodedBucket = encodeURIComponent(bucket);
      const encodedKey = keyRaw
        .split('/')
        .filter(Boolean)
        .map((p) => encodeURIComponent(p))
        .join('/');
      if (!encodedKey) return '';

      return `${base}/storage/v1/object/public/${encodedBucket}/${encodedKey}`;
    } catch {
      return '';
    }
  };

  const resolveMediaUrl = (p?: string | null): string => {
    if (!p) return '';
    try {
      const url = String(p);
      if (url.startsWith('http://') || url.startsWith('https://')) {
        try {
          if (url.includes('/storage/v1/object/sign/') && !/([?&])token=/.test(url)) {
            return url.replace('/storage/v1/object/sign/', '/storage/v1/object/public/');
          }
        } catch {}
        return url;
      }
      if (url.startsWith('static://')) return `/static/${url.slice('static://'.length).replace(/^\/*/, '')}`;
      if (url.startsWith('/static/')) return url;
      if (url.startsWith('static/')) return `/static/${url.slice('static/'.length).replace(/^\/*/, '')}`;
      if (url.startsWith('/storage/v1/') || url.startsWith('storage/v1/')) {
        if (!supabaseBase) return '';
        let rel = url.startsWith('/') ? url : `/${url}`;
        if (rel.startsWith('/storage/v1/object/sign/')) {
          rel = rel.replace('/storage/v1/object/sign/', '/storage/v1/object/public/');
        }
        return `${supabaseBase.replace(/\/$/, '')}${rel}`;
      }
      if (url.startsWith('/')) return url;
      return `${apiBase}/${url}`;
    } catch {
      return '';
    }
  };

  const inferPreviewKind = (src: string, m?: any): 'image' | 'video' => {
    const raw = String(m?.mime_type || m?.type || '').toLowerCase();
    if (raw.startsWith('video/')) return 'video';
    const s = String(src || '').toLowerCase();
    const base = s.split('?', 1)[0].split('#', 1)[0];
    if (base.endsWith('.mp4') || base.endsWith('.webm') || base.endsWith('.mov') || base.endsWith('.m4v')) return 'video';
    return 'image';
  };

  const getWorkflowPreview = (wf: SavedWorkflow): { src: string; kind: 'image' | 'video'; raw: string } | null => {
    try {
      const steps = Array.isArray(wf?.steps) ? (wf.steps as any[]) : [];
      let firstVideo: { src: string; kind: 'image' | 'video'; raw: string } | null = null;
      const broken = brokenPreviewById[wf.id] || {};

      const persisted = (wf as any)?.preview;
      if (persisted && typeof persisted === 'object') {
        const persistedKind: any = persisted.kind === 'video' ? 'video' : 'image';
        const persistedRaw =
          (typeof persisted.src === 'string' && persisted.src) ||
          (typeof persisted.raw === 'string' && persisted.raw) ||
          '';
        const persistedResolved = persistedRaw ? resolveMediaUrl(persistedRaw) : '';
        if (persistedResolved && !broken[persistedResolved]) {
          return { src: persistedResolved, kind: persistedKind, raw: persistedRaw || persistedResolved };
        }
        const persistedRefResolved = persisted?.storage_ref
          ? resolveMediaUrl(buildSupabasePublicUrlFromRef(persisted.storage_ref))
          : '';
        if (persistedRefResolved && !broken[persistedRefResolved]) {
          return { src: persistedRefResolved, kind: persistedKind, raw: persistedRaw || persistedRefResolved };
        }
      }

      const cached = cachedPreviewById[wf.id];
      if (cached && typeof cached === 'object') {
        const cachedKind: any = cached.kind === 'video' ? 'video' : 'image';
        const cachedRawFallback = typeof cached.raw === 'string' ? cached.raw : '';
        const rawCandidates: string[] = [];
        if (Array.isArray(cached.candidates)) {
          for (const c of cached.candidates) {
            if (typeof c === 'string' && c && !c.startsWith('storage_ref:')) rawCandidates.push(c);
          }
        }
        if (typeof cached.raw === 'string' && cached.raw) rawCandidates.push(cached.raw);
        for (const raw of Array.from(new Set(rawCandidates))) {
          const cachedResolved = raw ? resolveMediaUrl(raw) : '';
          if (cachedResolved && !broken[cachedResolved]) {
            return { src: cachedResolved, kind: cachedKind, raw: raw || cachedResolved };
          }
        }
        const refResolved = cached?.storage_ref ? resolveMediaUrl(buildSupabasePublicUrlFromRef(cached.storage_ref)) : '';
        if (refResolved && !broken[refResolved]) {
          return { src: refResolved, kind: cachedKind, raw: cachedRawFallback || refResolved };
        }
      }

      const candidatesForMedia = (m: any): string[] => {
        const out: string[] = [];
        const fromRef = buildSupabasePublicUrlFromRef(m?.storage_ref);
        if (fromRef) out.push(fromRef);
        for (const v of [m?.url, m?.serverFilePath, m?.uri, m?.before_url]) {
          if (typeof v === 'string' && v) out.push(v);
        }
        return Array.from(new Set(out));
      };

      for (let i = 0; i < steps.length; i++) {
        const media = steps[i]?.media;
        if (!Array.isArray(media) || media.length === 0) continue;
        for (let j = 0; j < media.length; j++) {
          const m = media[j];
          const rawCandidates = candidatesForMedia(m);
          for (const raw of rawCandidates) {
            if (!raw) continue;
            const resolved = resolveMediaUrl(raw);
            if (!resolved) continue;
            if (broken[resolved]) continue;
            const kind = inferPreviewKind(raw, m);

            if (kind === 'image') {
              return { src: resolved, kind, raw };
            }
            if (!firstVideo && kind === 'video') {
              firstVideo = { src: resolved, kind, raw };
            }
          }
        }
      }

      if (firstVideo) return firstVideo;
    } catch {
      return null;
    }
    return null;
  };

  if (savedLoading && (!savedWorkflows || savedWorkflows.length === 0)) {
    return (
      <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--editor-text-muted)' }}>
        <Loader2 className="animate-spin h-4 w-4" /> Loading workflows…
      </div>
    );
  }

  if (!savedWorkflows || savedWorkflows.length === 0) {
    return (
      <div 
        className="relative overflow-hidden rounded-xl p-10 text-center"
        style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
      >
        <GlowingEffect
          spread={30}
          proximity={72}
          inactiveZone={0.16}
          borderWidth={1.5}
          movementDuration={0.2}
        />
        <div className="relative z-10">
          <p className="text-sm font-medium" style={{ color: 'var(--editor-text-secondary)' }}>No saved workflows yet</p>
          <p className="text-xs mt-1.5" style={{ color: 'var(--editor-text-muted)' }}>Create your first workflow to get started</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {visibleWorkflows.map((wf) => {
          const preview = getWorkflowPreview(wf);
          const publishState = publishStateByWorkflowId?.[wf.id];
          const isPublished = !!publishState?.isPublished;
          const isPublishing = publishingWorkflowId === wf.id;
          const isRecreated = isRecreatedWorkflow(wf);
          return (
            <div
              key={wf.id}
              className="relative rounded-xl transition-all duration-200 group overflow-hidden"
              style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
            >
              <GlowingEffect
                spread={32}
                proximity={74}
                inactiveZone={0.16}
                borderWidth={1.5}
                movementDuration={0.2}
              />

              <div
                className="relative w-full cursor-pointer"
                style={{ paddingBottom: '62%' }}
                onClick={() => onOpenWorkflow(wf.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onOpenWorkflow(wf.id);
                }}
              >
                <div className="absolute inset-0">
                  {preview?.src ? (
                    preview.kind === 'video' ? (
                      <video
                        src={preview.src}
                        className="w-full h-full object-cover"
                        muted
                        loop
                        playsInline
                        autoPlay
                        onError={() => {
                          setBrokenPreviewById((prev) => ({
                            ...prev,
                            [wf.id]: {
                              ...(prev[wf.id] || {}),
                              [preview.src]: true,
                            },
                          }));
                        }}
                      />
                    ) : (
                      <img
                        src={preview.src}
                        alt={wf.name || 'Workflow preview'}
                        className="w-full h-full object-cover"
                        loading="lazy"
                        onError={() => {
                          setBrokenPreviewById((prev) => ({
                            ...prev,
                            [wf.id]: {
                              ...(prev[wf.id] || {}),
                              [preview.src]: true,
                            },
                          }));
                        }}
                      />
                    )
                  ) : (
                    <div
                      className="w-full h-full"
                      style={{
                        background:
                          'radial-gradient(circle at 20% 20%, rgba(139,92,246,0.26), transparent 55%), radial-gradient(circle at 80% 80%, rgba(56,189,248,0.18), transparent 60%), linear-gradient(135deg, #07070a 0%, #0b1020 45%, #0a0a12 100%)',
                      }}
                    >
                      <div className="w-full h-full flex items-center justify-center text-xs" style={{ color: 'rgba(255,255,255,0.6)' }}>
                        Preview unavailable
                      </div>
                    </div>
                  )}
                  <div
                    className="absolute inset-0"
                    style={{
                      background: 'linear-gradient(180deg, rgba(0,0,0,0.05) 0%, rgba(0,0,0,0.55) 100%)',
                    }}
                  />
                </div>

                {runningWorkflowIds.has(wf.id) && (
                  <div
                    className="absolute top-2 left-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium"
                    style={{ background: 'var(--editor-accent-subtle)', color: 'var(--editor-accent)' }}
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Running
                  </div>
                )}

                {editingId !== wf.id && (
                  <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
                    {onShareWorkflow && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleShare(wf.id);
                        }}
                        disabled={sharingId === wf.id}
                        className="p-2 rounded-lg opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity disabled:opacity-60"
                        style={{ background: 'rgba(0,0,0,0.35)', color: 'white' }}
                        title={sharedId === wf.id ? 'Share link copied' : 'Share'}
                      >
                        {sharingId === wf.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : sharedId === wf.id ? (
                          <Check className="h-4 w-4" />
                        ) : (
                          <Share2 className="h-4 w-4" />
                        )}
                      </button>
                    )}
                    {onRenameWorkflow && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          startEditing(wf);
                        }}
                        className="p-2 rounded-lg opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                        style={{ background: 'rgba(0,0,0,0.35)', color: 'white' }}
                        title="Rename"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                    )}
                    {onDeleteWorkflow && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(wf.id, wf.name);
                        }}
                        disabled={deletingId === wf.id}
                        className="p-2 rounded-lg opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity disabled:opacity-60"
                        style={{ background: 'rgba(0,0,0,0.35)', color: 'white' }}
                        title="Delete"
                      >
                        {deletingId === wf.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div
                className="relative z-10 px-4 py-3.5 flex flex-col gap-1.5"
                style={{ borderTop: '1px solid var(--editor-border)' }}
              >
                {editingId === wf.id ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="flex-1 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2"
                      style={{
                        background: 'var(--editor-bg-secondary)',
                        border: '1px solid var(--editor-border)',
                        color: 'var(--editor-text-primary)',
                      }}
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleRename(wf.id);
                        if (e.key === 'Escape') cancelEditing();
                      }}
                      disabled={renaming}
                    />
                    <button
                      type="button"
                      onClick={() => handleRename(wf.id)}
                      disabled={renaming || !editName.trim()}
                      className="p-2 rounded-lg disabled:opacity-50"
                      style={{ color: 'var(--editor-success)' }}
                    >
                      {renaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={cancelEditing}
                      disabled={renaming}
                      className="p-2 rounded-lg"
                      style={{ color: 'var(--editor-text-muted)' }}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div className="text-sm font-medium leading-snug line-clamp-2" style={{ color: 'var(--editor-text-primary)' }}>
                    {wf.name || `Workflow ${wf.id.slice(0, 8)}`}
                  </div>
                )}

                <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                  {new Date(wf.created_at).toLocaleDateString()} · {new Date(wf.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </div>

                {editingId !== wf.id && !isRecreated && (
                  <div className="text-[11px]" style={{ color: isPublished ? 'var(--editor-success)' : 'var(--editor-text-muted)' }}>
                    {isPublished ? 'Live on Discover' : 'Hidden from Discover'}
                  </div>
                )}

                {editingId !== wf.id && isRecreated && (
                  <div className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>
                    Recreated from Discover
                  </div>
                )}

                {editingId !== wf.id && !isRecreated && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!onTogglePublish || isPublishing) return;
                      void onTogglePublish(wf.id);
                    }}
                    disabled={!onTogglePublish || isPublishing}
                    className="mt-1.5 w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors duration-150"
                    style={{
                      background: isPublished
                        ? 'color-mix(in srgb, var(--editor-bg-tertiary) 88%, transparent)'
                        : 'var(--editor-accent-subtle)',
                      color: isPublished ? 'var(--editor-text-primary)' : 'var(--editor-accent)',
                      border: `1px solid ${isPublished ? 'var(--editor-border)' : 'color-mix(in srgb, var(--editor-accent) 24%, var(--editor-border))'}`,
                    }}
                  >
                    {isPublishing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : isPublished ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Globe className="h-3.5 w-3.5" />
                    )}
                    {isPublishing ? (isPublished ? 'Unpublishing…' : 'Publishing…') : (isPublished ? 'Unpublish' : 'Publish')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(v => !v)}
          className="w-full px-4 py-2.5 rounded-xl text-xs font-medium transition-all duration-200 hover:opacity-80"
          style={{
            background: 'var(--editor-bg-secondary)',
            border: '1px solid var(--editor-border)',
            color: 'var(--editor-text-muted)',
          }}
        >
          {showAll ? 'Show fewer workflows' : `Show ${hiddenCount} more workflow${hiddenCount === 1 ? '' : 's'}`}
        </button>
      )}
    </div>
  );
}
