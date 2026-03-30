'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';

const VISUAL_TRANSITIONS = [
  { type: 'crossfade', label: 'Crossfade', description: 'Blend the outgoing and incoming clips smoothly.' },
  { type: 'wipe_left', label: 'Wipe Left', description: 'Reveal the next clip with a directional wipe.' },
  { type: 'slide_left', label: 'Slide Left', description: 'Slide into the next clip for a dynamic handoff.' },
  { type: 'dip_to_black', label: 'Dip to Black', description: 'Fade down briefly before bringing in the next clip.' },
  { type: 'none', label: 'Hard Cut', description: 'Remove the transition and keep a sharp cut.' },
];

const AUDIO_TRANSITIONS = [
  { type: 'audio_crossfade', label: 'Audio Crossfade', description: 'Blend the overlapping audio smoothly.' },
  { type: 'none', label: 'Hard Cut', description: 'Remove the transition and keep an abrupt handoff.' },
];

type TimelineEditorProps = {
  timeline: any;
  onTimelineChange: (updater: (prev: any) => any) => void;
  currentTime?: number;
  onSeek?: (time: number) => void;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onExport?: () => void;
  onSplitStateChange?: (canSplit: boolean, splitFn: (() => void) | null) => void;
  selectedClip?: { trackId: string; clipId: string } | null;
  onSelectionChange?: (clip: { trackId: string; clipId: string } | null) => void;
  zoom?: number;
  onZoomChange?: (zoom: number) => void;
};

function createId() {
  try {
    if (typeof crypto !== 'undefined' && (crypto as any).randomUUID) {
      return (crypto as any).randomUUID();
    }
  } catch {}
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function formatSeconds(value: number | undefined): string {
  if (!value || !isFinite(value) || value <= 0) return '1.0s';
  const rounded = Math.round(value * 10) / 10;
  return `${rounded.toFixed(1)}s`;
}

function formatTransitionLabel(value: string | undefined): string {
  const raw = String(value || '').trim();
  if (!raw) return 'Transition';
  return raw
    .split('_')
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

const TimelineEditor: React.FC<TimelineEditorProps> = ({
  timeline,
  onTimelineChange,
  currentTime,
  onSeek,
  isPlaying,
  onTogglePlay,
  onExport,
  onSplitStateChange,
  selectedClip: propSelectedClip,
  onSelectionChange,
  zoom: controlledZoom,
  onZoomChange,
}) => {
  const [dragOverTrackId, setDragOverTrackId] = useState<string | null>(null);
  const [isDraggingPlayhead, setIsDraggingPlayhead] = useState(false);
  const [internalZoom, setInternalZoom] = useState(1.5);
  const [transitionEditor, setTransitionEditor] = useState<{
    trackId: string;
    clipId: string;
    previousClipId: string;
    start: number;
    end: number;
    duration: number;
    type: string;
    kind: string;
    label: string;
  } | null>(null);
  const timelineViewportRef = useRef<HTMLDivElement | null>(null);
  const timelineBodyRef = useRef<HTMLDivElement | null>(null);

  // Resize state
  const [resizing, setResizing] = useState<{
    trackId: string;
    clipId: string;
    edge: 'left' | 'right';
    initialMouseX: number;
    initialStart: number;
    initialDuration: number;
    initialMediaOffset: number;
    maxDuration: number; // original media duration (source)
    speed: number;
  } | null>(null);

  // Snap indicator state - shows a line when snapping occurs
  const [snapIndicator, setSnapIndicator] = useState<number | null>(null);

  // Selected clip state (controlled or uncontrolled)
  const [internalSelectedClip, setInternalSelectedClip] = useState<{ trackId: string; clipId: string } | null>(null);
  const selectedClip = propSelectedClip !== undefined ? propSelectedClip : internalSelectedClip;
  const zoom =
    typeof controlledZoom === 'number' && Number.isFinite(controlledZoom) && controlledZoom > 0
      ? controlledZoom
      : internalZoom;

  const setSelectedClip = useCallback(
    (clip: { trackId: string; clipId: string } | null) => {
      if (onSelectionChange) {
        onSelectionChange(clip);
      }
      if (propSelectedClip === undefined) {
        setInternalSelectedClip(clip);
      }
    },
    [onSelectionChange, propSelectedClip]
  );

  const setZoom = useCallback(
    (nextZoom: number) => {
      const safeZoom = Number.isFinite(nextZoom) && nextZoom > 0 ? nextZoom : 1.5;
      if (onZoomChange) {
        onZoomChange(safeZoom);
      }
      if (controlledZoom === undefined) {
        setInternalZoom(safeZoom);
      }
    },
    [controlledZoom, onZoomChange],
  );

  const tracks = Array.isArray(timeline?.tracks)
    ? timeline.tracks
    : [
        { id: 'video', label: 'Video', clips: [] },
        { id: 'image', label: 'Images', clips: [] },
        { id: 'audio', label: 'Audio', clips: [] },
      ];

  // Calculate content duration.
  // Prefer the last visual clip (video/images) as the project end so that a long
  // audio tail does not stretch the entire timeline when there are visuals.
  // If there are no visual clips at all, fall back to the last audio clip.
  const contentDuration = useMemo(() => {
    if (!Array.isArray(tracks) || tracks.length === 0) return 0;

    let visualMaxEnd = 0;
    let audioMaxEnd = 0;

    for (const track of tracks as any[]) {
      const id = String(track?.id ?? '').toLowerCase();
      const clips = Array.isArray(track?.clips) ? track.clips : [];
      for (const clip of clips) {
        const end = typeof clip?.endTime === 'number' && isFinite(clip.endTime) ? clip.endTime : 0;
        if (!Number.isFinite(end) || end <= 0) continue;
        if (id === 'audio') {
          if (end > audioMaxEnd) audioMaxEnd = end;
        } else if (id === 'video' || id === 'image' || id === 'images') {
          if (end > visualMaxEnd) visualMaxEnd = end;
        }
      }
    }

    const maxEnd = Math.max(visualMaxEnd, audioMaxEnd);
    return Number.isFinite(maxEnd) && maxEnd > 0 ? maxEnd : 0;
  }, [tracks]);

  // Timeline view duration: content + 20% buffer, min 30s, max 10 min (600s)
  const MIN_TIMELINE_DURATION = 30;
  const MAX_TIMELINE_DURATION = 600;
  const totalDuration = useMemo(() => {
    if (contentDuration <= 0) return MIN_TIMELINE_DURATION;
    const withBuffer = contentDuration * 1.2; // 20% buffer after content
    return Math.min(MAX_TIMELINE_DURATION, Math.max(MIN_TIMELINE_DURATION, withBuffer));
  }, [contentDuration]);

  const pixelsPerSecond = useMemo(() => 52 * Math.max(1, zoom), [zoom]);
  const timelineCanvasWidth = useMemo(
    () => Math.max(720, totalDuration > 0 ? totalDuration * pixelsPerSecond : 720),
    [pixelsPerSecond, totalDuration],
  );

  // Clamp currentTime to content bounds (not total viewable timeline)
  const normalizedCurrentTime =
    typeof currentTime === 'number' && Number.isFinite(currentTime) && contentDuration > 0
      ? Math.min(Math.max(currentTime, 0), contentDuration)
      : 0;

  const playheadPercent = totalDuration > 0 ? (normalizedCurrentTime / totalDuration) * 100 : 0;
  const playheadLeftPx = normalizedCurrentTime * pixelsPerSecond;

  // Snap threshold in seconds. Small enough that clips mostly follow the cursor,
  // but large enough to clearly snap when close to another edge.
  const SNAP_THRESHOLD = 0.15;

  // Collect all snap points (playhead + all clip edges)
  const getSnapPoints = (excludeClipId?: string): number[] => {
    const points: number[] = [];
    // Add playhead position
    if (typeof currentTime === 'number' && Number.isFinite(currentTime)) {
      points.push(currentTime);
    }
    // Add all clip start/end times
    for (const track of tracks as any[]) {
      const clips = Array.isArray(track?.clips) ? track.clips : [];
      for (const clip of clips) {
        if (excludeClipId && String(clip.id) === excludeClipId) continue;
        const start = Number(clip?.startTime ?? 0);
        const end = Number(clip?.endTime ?? 0);
        if (Number.isFinite(start)) points.push(start);
        if (Number.isFinite(end)) points.push(end);
      }
    }
    // Add 0 (timeline start)
    points.push(0);
    return points;
  };

  // Apply snapping to a value, returns [snappedValue, snappedToPoint or null]
  const applySnapWithIndicator = (value: number, snapPoints: number[]): [number, number | null] => {
    for (const point of snapPoints) {
      if (Math.abs(value - point) <= SNAP_THRESHOLD) {
        return [point, point];
      }
    }
    return [value, null];
  };

  // Simple version without indicator tracking
  const applySnap = (value: number, snapPoints: number[]): number => {
    return applySnapWithIndicator(value, snapPoints)[0];
  };

  const normalizeTrack = (track: any) => {
    const clips = Array.isArray(track?.clips) ? track.clips.slice() : [];
    const sortedClips = clips
      .map((clip: any) => {
        const baseStart =
          typeof clip?.startTime === 'number' && isFinite(clip.startTime) && clip.startTime >= 0
            ? clip.startTime
            : 0;
        let duration: number;
        if (typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0) {
          duration = clip.duration;
        } else {
          const delta = Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0);
          duration = Number.isFinite(delta) && delta > 0 ? delta : 3;
        }
        const endTime = baseStart + duration;
        return { ...clip, startTime: baseStart, duration, endTime };
      })
      .sort((a: any, b: any) => {
        const sa = Number(a?.startTime ?? 0);
        const sb = Number(b?.startTime ?? 0);
        return sa - sb;
      });
    const nextClips = sortedClips.map((clip: any, index: number) => {
      const prev = index > 0 ? sortedClips[index - 1] : null;
      const existingTransition = clip?.transition && typeof clip.transition === 'object' ? clip.transition : null;
      if (!prev || !existingTransition) {
        return existingTransition ? { ...clip, transition: null } : clip;
      }
      const overlapDuration = Math.max(0, Number(prev.endTime ?? 0) - Number(clip.startTime ?? 0));
      if (overlapDuration <= 0 || String(existingTransition.previousClipId || '') !== String(prev.id)) {
        return { ...clip, transition: null };
      }
      return {
        ...clip,
        transition: {
          ...existingTransition,
          previousClipId: String(prev.id),
          duration: overlapDuration,
        },
      };
    });
    return { ...track, clips: nextClips };
  };

  // Helper to get video/audio duration from URL
  const getMediaDuration = (url: string, mediaType: 'video' | 'audio'): Promise<number> => {
    return new Promise((resolve) => {
      const el = document.createElement(mediaType);
      el.preload = 'metadata';
      el.onloadedmetadata = () => {
        const dur = el.duration;
        resolve(Number.isFinite(dur) && dur > 0 ? dur : 3);
        el.src = '';
      };
      el.onerror = () => {
        resolve(3); // fallback
        el.src = '';
      };
      // Timeout fallback
      setTimeout(() => {
        if (!el.duration || !Number.isFinite(el.duration)) {
          resolve(3);
          el.src = '';
        }
      }, 5000);
      el.src = url;
    });
  };

  const coerceDurationFromMeta = (meta: any): number | undefined => {
    if (!meta || typeof meta !== 'object') return undefined;
    const coerce = (val: any): number | undefined => {
      if (typeof val === 'number' && isFinite(val) && val > 0) return val;
      if (typeof val === 'string') {
        let s = val.trim().toLowerCase();
        if (!s) return undefined;
        if (s.endsWith('s')) s = s.slice(0, -1);
        const n = parseFloat(s);
        return Number.isFinite(n) && n > 0 ? n : undefined;
      }
      return undefined;
    };

    const candidateKeys = [
      'duration',
      'duration_seconds',
      'video_length',
      'seconds',
      'video_duration',
      'length',
    ];
    for (const key of candidateKeys) {
      if (Object.prototype.hasOwnProperty.call(meta, key)) {
        const v = coerce((meta as any)[key]);
        if (v !== undefined) return v;
      }
    }
    return undefined;
  };

  const handleTrackDrop = async (trackId: string, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverTrackId(null);

    // Capture drop position before React pools the event
    const dropClientX = e.clientX;
    const trackRect = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.();

    let raw = '';
    try {
      raw =
        e.dataTransfer.getData('application/x-timeline-clip') ||
        e.dataTransfer.getData('application/x-media-item') ||
        e.dataTransfer.getData('text/plain');
    } catch {}
    if (!raw) return;

    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }

    if (!payload || !payload.source) return;

    // Handle moving an existing timeline clip when dropped on this track
    if (payload.source === 'timeline-clip') {
      const fromTrackId = String(payload.trackId);
      const clipId = String(payload.clipId);
      const offsetPx =
        typeof payload.offsetPx === 'number' && Number.isFinite(payload.offsetPx)
          ? payload.offsetPx
          : null;
      if (!fromTrackId || !clipId) return;

      onTimelineChange(prev => {
        const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
        const fromIndex = prevTracks.findIndex((t: any) => String(t.id) === fromTrackId);
        const targetIndex = prevTracks.findIndex((t: any) => String(t.id) === String(trackId));
        // Do not allow moving clips between tracks
        if (fromIndex === -1 || targetIndex === -1 || fromIndex !== targetIndex) return prev;

        const track = prevTracks[fromIndex];
        const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
        const sourceIndex = clips.findIndex((c: any) => String(c.id) === clipId);
        if (sourceIndex === -1) return prev;

        const moved = { ...clips[sourceIndex] };

        // Compute absolute start time based on horizontal drop position,
        // preserving the cursor's offset within the clip so it feels 1:1.
        let newStart = 0;
        if (trackRect && trackRect.width > 0 && totalDuration > 0) {
          const pxPerSecond = trackRect.width / totalDuration;
          let dropX = dropClientX - trackRect.left;
          if (offsetPx !== null && Number.isFinite(offsetPx)) {
            dropX -= offsetPx;
          }
          const clampedPx = Math.max(0, Math.min(trackRect.width, dropX));
          newStart = clampedPx / pxPerSecond;
        }
        // Apply snapping to clip start position
        const snapPoints = getSnapPoints(clipId);
        newStart = applySnap(newStart, snapPoints);
        newStart = Math.max(0, newStart); // ensure not negative
        moved.startTime = newStart;

        const remaining = clips.filter((c: any) => String(c.id) !== clipId);
        const nextClips = [...remaining, moved];
        const nextTrack = normalizeTrack({ ...track, clips: nextClips });
        const nextTracks = prevTracks.map((t: any, i: number) => (i === fromIndex ? nextTrack : t));
        return { ...prev, tracks: nextTracks };
      });

      return;
    }

    // Handle new media dropped from the media library
    if (payload.source === 'media-library') {
      const mediaId = payload.mediaId as string | undefined;
      const stepId = payload.stepId as string | undefined;
      if (!mediaId || !stepId) return;

      const name = (payload.name as string | undefined) || '';
      const url = (payload.url as string | undefined) || '';
      const meta = payload.metadata || {};
      const kind = (payload.kind as string | undefined)?.toLowerCase() || '';
      let durationFromMeta = coerceDurationFromMeta(meta);

      const trackIdLower = String(trackId).toLowerCase();
      const kindLower = kind;
      if (kindLower) {
        if (trackIdLower === 'video' && kindLower !== 'video') return;
        if (trackIdLower === 'image' && kindLower !== 'image') return;
        if (trackIdLower === 'audio' && kindLower !== 'audio') return;
      }

      // If no duration from metadata and it's a video/audio, try to extract it
      let baseDuration = durationFromMeta || 3;
      if (!durationFromMeta && url && (kindLower === 'video' || kindLower === 'audio')) {
        try {
          baseDuration = await getMediaDuration(url, kindLower as 'video' | 'audio');
        } catch {
          baseDuration = 3;
        }
      }

      onTimelineChange(prev => {
        const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
        const index = prevTracks.findIndex((t: any) => String(t.id) === String(trackId));
        const track = index >= 0 ? prevTracks[index] : { id: trackId, label: trackId, clips: [] };
        const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
        const duration = baseDuration;

        // Compute start time from horizontal drop position so the clip lands
        // roughly where the user drops it on the track.
        let startTime = 0;
        if (trackRect && trackRect.width > 0 && totalDuration > 0) {
          const ratio = (dropClientX - trackRect.left) / trackRect.width;
          const clampedRatio = Math.max(0, Math.min(1, ratio));
          startTime = clampedRatio * totalDuration;
        }

        // Gently snap new clips to nearby edges/playhead while keeping them
        // very close to the cursor drop point.
        const snapPoints = getSnapPoints();
        startTime = applySnap(startTime, snapPoints);
        startTime = Math.max(0, startTime);

        const endTime = startTime + duration;
        const clip = {
          id: createId(),
          mediaId,
          stepId,
          kind: kindLower || String(trackId).toLowerCase(),
          startTime,
          endTime,
          duration,
          originalDuration: duration, // store original media duration for resize limits
          mediaOffset: 0, // in seconds, how far into the source media this clip starts
          label: name || mediaId,
          url,
        };
        const nextTrack = normalizeTrack({ ...track, clips: [...clips, clip] });
        const nextTracks = index >= 0 ? prevTracks.map((t: any, i: number) => (i === index ? nextTrack : t)) : [...prevTracks, nextTrack];
        return { ...prev, tracks: nextTracks };
      });
    }
  };

  const handleDeleteClip = (trackId: string, clipId: string) => {
    onTimelineChange(prev => {
      const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
      const index = prevTracks.findIndex((t: any) => String(t.id) === String(trackId));
      if (index === -1) return prev;
      const track = prevTracks[index];
      const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
      const nextClips = clips.filter((c: any) => String(c.id) !== String(clipId));
      const nextTrack = normalizeTrack({ ...track, clips: nextClips });
      const nextTracks = prevTracks.map((t: any, i: number) => (i === index ? nextTrack : t));
      return { ...prev, tracks: nextTracks };
    });
    // Clear selection if deleted clip was selected
    if (selectedClip?.clipId === clipId) {
      setSelectedClip(null);
    }
  };

  // Split clip at playhead position
  const handleSplitAtPlayhead = useCallback(() => {
    if (!selectedClip) return;
    if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) return;
    const { trackId, clipId } = selectedClip;
    const splitTime = currentTime;

    onTimelineChange(prev => {
      const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
      const trackIndex = prevTracks.findIndex((t: any) => String(t.id) === trackId);
      if (trackIndex === -1) return prev;

      const track = prevTracks[trackIndex];
      const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
      const clipIndex = clips.findIndex((c: any) => String(c.id) === clipId);
      if (clipIndex === -1) return prev;

      const clip = clips[clipIndex];
      const clipStart = Number(clip.startTime ?? 0);
      const clipEnd = Number(clip.endTime ?? 0);
      const mediaOffset =
        typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
          ? (clip as any).mediaOffset
          : 0;

      // Check if playhead is within this clip
      if (splitTime <= clipStart || splitTime >= clipEnd) return prev;

      // Create two new clips from the split
      const firstClip = {
        ...clip,
        id: clip.id,
        endTime: splitTime,
        duration: splitTime - clipStart,
        mediaOffset,
      };

      const secondClip = {
        ...clip,
        id: createId(),
        startTime: splitTime,
        endTime: clipEnd,
        duration: clipEnd - splitTime,
        mediaOffset: mediaOffset + (splitTime - clipStart),
      };

      // Replace original clip with the two new clips
      const nextClips = [
        ...clips.slice(0, clipIndex),
        firstClip,
        secondClip,
        ...clips.slice(clipIndex + 1),
      ];

      const nextTrack = normalizeTrack({ ...track, clips: nextClips });
      const nextTracks = prevTracks.map((t: any, i: number) => (i === trackIndex ? nextTrack : t));
      return { ...prev, tracks: nextTracks };
    });

    // Select the second clip after split
    setSelectedClip(null);
  }, [selectedClip, currentTime, onTimelineChange]);

  const handleMoveClip = (trackId: string, clipId: string, direction: 'left' | 'right') => {
    onTimelineChange(prev => {
      const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
      const index = prevTracks.findIndex((t: any) => String(t.id) === String(trackId));
      if (index === -1) return prev;
      const track = prevTracks[index];
      const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
      const ci = clips.findIndex((c: any) => String(c.id) === String(clipId));
      if (ci === -1) return prev;
      const targetIndex = direction === 'left' ? ci - 1 : ci + 1;
      if (targetIndex < 0 || targetIndex >= clips.length) return prev;
      const nextClips = clips.slice();
      const [moved] = nextClips.splice(ci, 1);
      nextClips.splice(targetIndex, 0, moved);
      const nextTrack = normalizeTrack({ ...track, clips: nextClips });
      const nextTracks = prevTracks.map((t: any, i: number) => (i === index ? nextTrack : t));
      return { ...prev, tracks: nextTracks };
    });
  };

  const handleClipDragStart = (trackId: string, clipId: string, e: React.DragEvent<HTMLDivElement>) => {
    try {
      const rect = (e.currentTarget as HTMLDivElement | null)?.getBoundingClientRect?.();
      const offsetPx = rect ? e.clientX - rect.left : null;

      e.dataTransfer.setData(
        'application/x-timeline-clip',
        JSON.stringify({
          source: 'timeline-clip',
          trackId: String(trackId),
          clipId: String(clipId),
          offsetPx,
        }),
      );
      e.dataTransfer.effectAllowed = 'move';
    } catch {}
  };

  const handleClipDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {}
  };

  const handleTrackDragOver = (trackId: string, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    let allowHighlight = true;
    try {
      const dt = e.dataTransfer;
      const types = dt && (dt as any).types ? Array.from((dt as any).types as string[]) : [];
      if (types.includes('application/x-timeline-clip')) {
        // For timeline clips, only allow move within the same track
        let fromTrackId: string | null = null;
        try {
          const raw = dt.getData('application/x-timeline-clip');
          if (raw) {
            const payload = JSON.parse(raw);
            if (payload && payload.source === 'timeline-clip' && payload.trackId) {
              fromTrackId = String(payload.trackId);
            }
          }
        } catch {}

        if (fromTrackId && fromTrackId !== String(trackId)) {
          dt.dropEffect = 'none';
          allowHighlight = false;
        } else {
          dt.dropEffect = 'move';
        }
      } else {
        dt.dropEffect = 'copy';
      }
    } catch {}
    if (allowHighlight) {
      setDragOverTrackId(trackId);
    } else {
      setDragOverTrackId(prev => (prev === trackId ? null : prev));
    }
  };

  const handleTrackDragLeave = (trackId: string, e: React.DragEvent<HTMLDivElement>) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = e.clientX;
    const y = e.clientY;
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      setDragOverTrackId(prev => (prev === trackId ? null : prev));
    }
  };

  const handleScrubAtClientX = (clientX: number) => {
    if (!onSeek || !timelineBodyRef.current || !totalDuration || totalDuration <= 0) return;
    const rect = timelineBodyRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    const clampedRatio = Math.max(0, Math.min(1, ratio));
    // Convert ratio to time based on viewable duration, but clamp to content bounds
    const rawTime = clampedRatio * totalDuration;
    const nextTime = contentDuration > 0 ? Math.min(rawTime, contentDuration) : rawTime;
    onSeek(nextTime);
  };

  const handleTimelineMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && target.closest('[data-timeline-clip="true"]')) {
      return;
    }
    // Clear selection when clicking on empty timeline area
    setSelectedClip(null);
    if (!onSeek || !totalDuration || totalDuration <= 0) return;
    e.preventDefault();
    handleScrubAtClientX(e.clientX);
    setIsDraggingPlayhead(true);
  };

  useEffect(() => {
    if (!isDraggingPlayhead) return;
    const handleMouseMove = (event: MouseEvent) => {
      handleScrubAtClientX(event.clientX);
    };
    const handleMouseUp = () => {
      setIsDraggingPlayhead(false);
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDraggingPlayhead, totalDuration, onSeek]);

  // Handle resize start
  const handleResizeStart = (
    trackId: string,
    clipId: string,
    edge: 'left' | 'right',
    e: React.MouseEvent,
  ) => {
    e.preventDefault();
    e.stopPropagation();

    // Find the clip to get initial values
    const track = tracks.find((t: any) => String(t.id) === trackId);
    if (!track) return;
    const clip = (track.clips as any[])?.find((c: any) => String(c.id) === clipId);
    if (!clip) return;

    const start = Number(clip.startTime ?? 0);
    const duration =
      typeof clip.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
        ? clip.duration
        : (Number(clip.endTime ?? 0) - start) || 3;

    const mediaOffset =
      typeof (clip as any).mediaOffset === 'number' && isFinite((clip as any).mediaOffset) && (clip as any).mediaOffset >= 0
        ? (clip as any).mediaOffset
        : 0;

    // Get max duration from clip's original media duration (or current duration if not set)
    const maxDuration =
      typeof clip.originalDuration === 'number' && isFinite(clip.originalDuration) && clip.originalDuration > 0
        ? clip.originalDuration
        : typeof clip.mediaDuration === 'number' && isFinite(clip.mediaDuration) && clip.mediaDuration > 0
        ? clip.mediaDuration
        : duration; // fallback to current duration if no original is stored

    const speed = typeof clip.speed === 'number' && isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1.0;

    setResizing({
      trackId,
      clipId,
      edge,
      initialMouseX: e.clientX,
      initialStart: start,
      initialDuration: duration,
      initialMediaOffset: mediaOffset,
      maxDuration,
      speed,
    });
  };

  // Handle resize mouse move and mouse up
  useEffect(() => {
    if (!resizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const body = timelineBodyRef.current;
      if (!body || totalDuration <= 0) return;

      const rect = body.getBoundingClientRect();
      const pxPerSecond = rect.width / totalDuration;
      const deltaPx = e.clientX - resizing.initialMouseX;
      const deltaSec = deltaPx / pxPerSecond;

      // Calculate snap point first (outside of onTimelineChange to avoid setState during render)
      const snapPoints = getSnapPoints(resizing.clipId);
      let snapPoint: number | null = null;

      if (resizing.edge === 'left') {
        let newStart = resizing.initialStart + deltaSec;
        const [, snappedTo] = applySnapWithIndicator(newStart, snapPoints);
        snapPoint = snappedTo;
      } else {
        let newEnd = resizing.initialStart + resizing.initialDuration + deltaSec;
        const [, snappedTo] = applySnapWithIndicator(newEnd, snapPoints);
        snapPoint = snappedTo;
      }

      // Update snap indicator before timeline change
      setSnapIndicator(snapPoint);

      onTimelineChange((prev: any) => {
        const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
        const trackIndex = prevTracks.findIndex((t: any) => String(t.id) === resizing.trackId);
        if (trackIndex === -1) return prev;

        const track = prevTracks[trackIndex];
        const clips = Array.isArray(track.clips) ? track.clips.slice() : [];
        const clipIndex = clips.findIndex((c: any) => String(c.id) === resizing.clipId);
        if (clipIndex === -1) return prev;

        const clip = { ...clips[clipIndex] };
        const minDuration = 0.5; // minimum clip duration
        // Images can be extended freely; video/audio are constrained to original duration
        const trackIdLower = String(track.id).toLowerCase();
        const isImage = trackIdLower === 'image' || trackIdLower === 'images';

        if (resizing.edge === 'left') {
          // Dragging left edge: adjust startTime and (for video/audio) mediaOffset, keep endTime fixed
          let newStart = resizing.initialStart + deltaSec;
          const originalEnd = resizing.initialStart + resizing.initialDuration;
          // Apply snapping to newStart
          newStart = applySnap(newStart, snapPoints);

          // Clamp: can't go below 0, can't make duration less than minDuration
          if (isImage) {
            // Images: no max duration constraint or media offset
            newStart = Math.max(0, Math.min(newStart, originalEnd - minDuration));
            clip.startTime = newStart;
            clip.duration = originalEnd - newStart;
            clip.endTime = originalEnd;
          } else {
            // Video/Audio: can't exceed original media duration
            // Source Duration = resizing.maxDuration
            // Timeline Duration available = resizing.maxDuration / speed
            const maxTimelineDuration = resizing.maxDuration / resizing.speed;
            const minStart = originalEnd - maxTimelineDuration;
            newStart = Math.max(minStart, Math.max(0, Math.min(newStart, originalEnd - minDuration)));

            const newDuration = originalEnd - newStart;
            // Update mediaOffset so trimming from the left skips the beginning of the source media
            // Delta Timeline = newStart - initialStart
            // Delta Source = Delta Timeline * speed
            let newMediaOffset = resizing.initialMediaOffset + ((newStart - resizing.initialStart) * resizing.speed);
            
            // Max Offset (source) = Total Source - Used Source
            // Used Source = newDuration * speed
            const maxOffset = Math.max(0, resizing.maxDuration - (newDuration * resizing.speed));
            newMediaOffset = Math.max(0, Math.min(newMediaOffset, maxOffset));

            (clip as any).mediaOffset = newMediaOffset;
            clip.startTime = newStart;
            clip.duration = newDuration;
            clip.endTime = originalEnd;
          }
        } else {
          // Dragging right edge: adjust duration/endTime, keep startTime fixed
          let newEnd = resizing.initialStart + resizing.initialDuration + deltaSec;
          // Apply snapping to newEnd
          newEnd = applySnap(newEnd, snapPoints);
          let newDuration = newEnd - resizing.initialStart;
          // Clamp: can't go below minDuration
          if (isImage) {
            // Images: no max duration constraint
            newDuration = Math.max(minDuration, newDuration);
          } else {
            // Video/Audio: can't exceed original media duration
            const maxTimelineDuration = resizing.maxDuration / resizing.speed;
            newDuration = Math.max(minDuration, Math.min(newDuration, maxTimelineDuration));
          }
          clip.duration = newDuration;
          clip.endTime = resizing.initialStart + newDuration;
        }

        clips[clipIndex] = clip;
        const nextTrack = { ...track, clips };
        const nextTracks = prevTracks.map((t: any, i: number) => (i === trackIndex ? nextTrack : t));
        return { ...prev, tracks: nextTracks };
      });
    };

    const handleMouseUp = () => {
      setResizing(null);
      setSnapIndicator(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [resizing, totalDuration, onTimelineChange]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is typing in an input field
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      // Space: toggle play/pause
      if (e.code === 'Space') {
        e.preventDefault();
        onTogglePlay?.();
      }

      // S: split selected clip at playhead
      if (e.code === 'KeyS' && !e.ctrlKey && !e.metaKey) {
        if (selectedClip) {
          handleSplitAtPlayhead();
        }
      }

      // Delete/Backspace: delete selected clip
      if ((e.code === 'Delete' || e.code === 'Backspace') && selectedClip) {
        e.preventDefault();
        handleDeleteClip(selectedClip.trackId, selectedClip.clipId);
      }

      // Escape: clear selection
      if (e.code === 'Escape') {
        setSelectedClip(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onTogglePlay, selectedClip, handleSplitAtPlayhead]);

  // Check if selected clip is under playhead (for split button state)
  const canSplit = useMemo(() => {
    if (!selectedClip || typeof currentTime !== 'number') return false;
    const track = tracks.find((t: any) => String(t.id) === selectedClip.trackId);
    if (!track) return false;
    const clip = (track.clips as any[])?.find((c: any) => String(c.id) === selectedClip.clipId);
    if (!clip) return false;
    const clipStart = Number(clip.startTime ?? 0);
    const clipEnd = Number(clip.endTime ?? 0);
    return currentTime > clipStart && currentTime < clipEnd;
  }, [selectedClip, currentTime, tracks]);

  const overlapsByTrack = useMemo(() => {
    const map: Record<string, Array<{
      trackId: string;
      clipId: string;
      previousClipId: string;
      start: number;
      end: number;
      duration: number;
      type: string;
      label: string;
      kind: string;
    }>> = {};
    for (const track of tracks as any[]) {
      const clips = Array.isArray(track?.clips) ? [...track.clips] : [];
      clips.sort((a: any, b: any) => Number(a?.startTime ?? 0) - Number(b?.startTime ?? 0));
      const trackId = String(track?.id || '');
      const kind = trackId.toLowerCase();
      const overlaps: Array<{
        trackId: string;
        clipId: string;
        previousClipId: string;
        start: number;
        end: number;
        duration: number;
        type: string;
        label: string;
        kind: string;
      }> = [];
      for (let index = 1; index < clips.length; index += 1) {
        const previous = clips[index - 1];
        const current = clips[index];
        const overlapStart = Math.max(Number(previous?.startTime ?? 0), Number(current?.startTime ?? 0));
        const overlapEnd = Math.min(Number(previous?.endTime ?? 0), Number(current?.endTime ?? 0));
        const overlapDuration = overlapEnd - overlapStart;
        if (!Number.isFinite(overlapDuration) || overlapDuration <= 0.01) continue;
        const transition =
          current?.transition &&
          typeof current.transition === 'object' &&
          String(current.transition.previousClipId || '') === String(previous?.id || '')
            ? current.transition
            : null;
        const transitionType = String(transition?.type || 'none');
        overlaps.push({
          trackId,
          clipId: String(current?.id || ''),
          previousClipId: String(previous?.id || ''),
          start: overlapStart,
          end: overlapEnd,
          duration: overlapDuration,
          type: transitionType,
          label: transitionType === 'none' ? 'Add Transition' : formatTransitionLabel(transitionType),
          kind,
        });
      }
      map[trackId] = overlaps;
    }
    return map;
  }, [tracks]);

  const applyTransitionSelection = useCallback(
    (nextClipId: string, previousClipId: string, trackId: string, duration: number, type: string) => {
      onTimelineChange(prev => {
        const prevTracks = Array.isArray(prev?.tracks) ? prev.tracks.slice() : [];
        const trackIndex = prevTracks.findIndex((t: any) => String(t.id) === String(trackId));
        if (trackIndex === -1) return prev;
        const track = prevTracks[trackIndex];
        const clips = Array.isArray(track?.clips) ? track.clips.slice() : [];
        const clipIndex = clips.findIndex((clip: any) => String(clip.id) === String(nextClipId));
        if (clipIndex === -1) return prev;
        const nextTransition = type === 'none'
          ? null
          : {
              type,
              duration,
              previousClipId,
            };
        clips[clipIndex] = {
          ...clips[clipIndex],
          transition: nextTransition,
        };
        const nextTrack = normalizeTrack({ ...track, clips });
        const nextTracks = prevTracks.map((entry: any, index: number) => (index === trackIndex ? nextTrack : entry));
        return {
          ...prev,
          tracks: nextTracks,
        };
      });
      setTransitionEditor(null);
    },
    [onTimelineChange],
  );

  const transitionOptions = useMemo(() => {
    if (!transitionEditor) return VISUAL_TRANSITIONS;
    return transitionEditor.kind === 'audio' ? AUDIO_TRANSITIONS : VISUAL_TRANSITIONS;
  }, [transitionEditor]);

  // Notify parent of split state changes
  useEffect(() => {
    onSplitStateChange?.(canSplit, canSplit ? handleSplitAtPlayhead : null);
  }, [canSplit, handleSplitAtPlayhead, onSplitStateChange]);

  return (
    <div className="h-full min-w-0 flex flex-col border-l text-xs" style={{ background: 'var(--editor-bg-primary)', borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)' }}>
      <div className="flex-1 min-w-0 flex flex-col gap-2 p-2 overflow-x-hidden overflow-y-auto">
        <div className="flex flex-row gap-2">
          <div className="flex flex-col gap-2 px-2">
            {tracks.map((track: any) => (
              <div key={String(track.id)} className="flex items-center h-[56px]">
                <div className="w-16 text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--editor-text-muted)' }}>
                  {track.label}
                </div>
                <div className="flex-1 h-px" style={{ background: 'var(--editor-border)' }} />
              </div>
            ))}
          </div>

          <div ref={timelineViewportRef} className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
            <div
              ref={timelineBodyRef}
              className="relative flex flex-col gap-2 min-w-full"
              style={{ width: `${timelineCanvasWidth}px` }}
              onMouseDown={handleTimelineMouseDown}
            >
              {totalDuration > 0 && typeof currentTime === 'number' && Number.isFinite(currentTime) && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-amber-400 z-20"
                  style={{ left: `${playheadLeftPx}px` }}
                />
              )}
              {snapIndicator !== null && totalDuration > 0 && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-green-400 z-20"
                  style={{ left: `${snapIndicator * pixelsPerSecond}px` }}
                />
              )}

              {tracks.map((track: any) => {
                const isActive = dragOverTrackId === track.id;
                const overlaps = overlapsByTrack[String(track.id)] || [];
                return (
                  <div
                    key={String(track.id)}
                    className={`relative flex items-center gap-1 rounded-md border ${
                      isActive ? 'border-violet-500 bg-violet-500/10' : ''
                    } min-h-[56px] px-2 py-1`}
                    style={isActive ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)' }}
                    onDrop={e => handleTrackDrop(String(track.id), e)}
                    onDragOver={e => handleTrackDragOver(String(track.id), e)}
                    onDragLeave={e => handleTrackDragLeave(String(track.id), e)}
                  >
                    {Array.isArray(track.clips) && track.clips.length > 0 ? (
                      <div className="relative h-full min-h-[36px]" style={{ width: `${timelineCanvasWidth - 16}px` }}>
                        {track.clips.map((clip: any) => {
                          const duration = typeof clip?.duration === 'number' && isFinite(clip.duration) && clip.duration > 0
                            ? clip.duration
                            : (Number(clip?.endTime ?? 0) - Number(clip?.startTime ?? 0)) || 3;
                          const start = Number(clip?.startTime ?? 0);
                          const end = Number(clip?.endTime ?? (start + duration));
                          const isActiveClip =
                            typeof currentTime === 'number' && Number.isFinite(currentTime) && currentTime >= start && currentTime < end;
                          const isSelected = selectedClip?.trackId === String(track.id) && selectedClip?.clipId === String(clip.id);
                          const widthPx = Math.max(duration * pixelsPerSecond, 48);
                          const leftPx = start * pixelsPerSecond;
                          return (
                            <div
                              key={clip.id}
                              data-timeline-clip="true"
                              className={`absolute flex items-center gap-1 px-2 py-1 rounded-md text-[11px] whitespace-nowrap group cursor-pointer ${
                                isSelected
                                  ? 'bg-blue-500/30 border-2 border-blue-400'
                                  : isActiveClip
                                  ? 'bg-amber-500/25 border border-amber-400/70'
                                  : 'bg-violet-500/20 border border-violet-500/40'
                              } ${resizing?.clipId === clip.id ? 'ring-2 ring-amber-400' : ''}`}
                              style={{ width: `${widthPx}px`, left: `${leftPx}px` }}
                              draggable={!resizing}
                              onDragStart={e => handleClipDragStart(String(track.id), String(clip.id), e)}
                              onDragOver={handleClipDragOver}
                              onClick={e => {
                                e.stopPropagation();
                                setSelectedClip({ trackId: String(track.id), clipId: String(clip.id) });
                              }}
                            >
                              <div
                                className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize bg-transparent hover:bg-amber-400/40 rounded-l-md z-10"
                                onMouseDown={e => handleResizeStart(String(track.id), String(clip.id), 'left', e)}
                              />
                              <div
                                className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize bg-transparent hover:bg-amber-400/40 rounded-r-md z-10"
                                onMouseDown={e => handleResizeStart(String(track.id), String(clip.id), 'right', e)}
                              />
                              <span className="truncate max-w-[80px]">{clip.label || clip.mediaId}</span>
                              <span className="text-[10px] ml-1" style={{ color: 'color-mix(in srgb, var(--editor-text-primary) 85%, transparent)' }}>{formatSeconds(duration)}</span>
                              <button
                                type="button"
                                className="ml-1 px-1 rounded border border-red-500/60 text-[9px] text-red-300 hover:bg-red-500/20"
                                onClick={e => {
                                  e.stopPropagation();
                                  handleDeleteClip(String(track.id), String(clip.id));
                                }}
                              >
                                ✕
                              </button>
                            </div>
                          );
                        })}
                        {overlaps.map(overlap => {
                          const rawWidth = overlap.duration * pixelsPerSecond;
                          const widthPx = Math.max(20, rawWidth + 10);
                          const centerPx = overlap.start * pixelsPerSecond + rawWidth / 2;
                          const leftPx = Math.max(0, centerPx - widthPx / 2);
                          const isConfigured = overlap.type !== 'none';
                          return (
                            <button
                              key={`${overlap.previousClipId}:${overlap.clipId}`}
                              type="button"
                              className={`absolute top-1 bottom-1 rounded-full border text-[9px] font-medium px-1.5 z-30 ${
                                isConfigured
                                  ? 'border-fuchsia-400/80 bg-fuchsia-500/25 text-fuchsia-100'
                                  : 'border-amber-300/80 bg-amber-500/20 text-amber-100'
                              } hover:brightness-110`}
                              style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                              onClick={event => {
                                event.stopPropagation();
                                setTransitionEditor(overlap);
                              }}
                              title={`${overlap.label} • ${formatSeconds(overlap.duration)}`}
                            >
                              <span className="block truncate">{isConfigured ? overlap.label : '+'}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-[11px]" style={{ color: 'var(--editor-text-muted)' }}>Drop media here</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      {transitionEditor && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 px-4" onClick={() => setTransitionEditor(null)}>
          <div
            className="w-full max-w-xl rounded-2xl border p-5 shadow-2xl shadow-black/40"
            style={{ borderColor: 'var(--editor-border)', background: 'var(--editor-bg-elevated)', color: 'var(--editor-text-primary)' }}
            onClick={event => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h3 className="text-sm font-semibold" style={{ color: 'var(--editor-text-primary)' }}>Choose Transition</h3>
                <p className="text-xs mt-1" style={{ color: 'var(--editor-text-muted)' }}>
                  Overlap: {formatSeconds(transitionEditor.duration)}
                </p>
              </div>
              <button
                type="button"
                className="rounded-md border px-2 py-1 text-[11px] hover:bg-black/5 dark:hover:bg-white/[0.06]"
                style={{ borderColor: 'var(--editor-border)', color: 'var(--editor-text-secondary)' }}
                onClick={() => setTransitionEditor(null)}
              >
                Close
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {transitionOptions.map(option => {
                const isSelectedOption = option.type === transitionEditor.type;
                return (
                  <button
                    key={option.type}
                    type="button"
                    className={`rounded-xl border px-4 py-3 text-left transition-colors ${
                      isSelectedOption
                        ? 'border-violet-400 bg-violet-500/15 text-white'
                        : 'hover:bg-black/5 dark:hover:bg-white/[0.06]'
                    }`}
                    style={isSelectedOption ? undefined : { borderColor: 'var(--editor-border)', background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-primary)' }}
                    onClick={() =>
                      applyTransitionSelection(
                        transitionEditor.clipId,
                        transitionEditor.previousClipId,
                        transitionEditor.trackId,
                        transitionEditor.duration,
                        option.type,
                      )
                    }
                  >
                    <div className="text-sm font-medium">{option.label}</div>
                    <div className="text-[11px] mt-1" style={{ color: 'var(--editor-text-muted)' }}>{option.description}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default TimelineEditor;
