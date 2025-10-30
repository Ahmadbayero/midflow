import { NextRequest, NextResponse } from 'next/server';

// Extend the timeout for this long-running endpoint
export const maxDuration = 600; // 10 minutes timeout
export const dynamic = 'force-dynamic';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000';

export async function POST(request: NextRequest) {
  try {
    // Get the request body
    const body = await request.json();

    // Acquire token from Supabase cookie or Authorization header
    let token =
      request.cookies.get('sb-access-token')?.value ||
      request.headers.get('authorization')?.replace(/^[Bb]earer\s+/, '');

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const guestRef = request.cookies.get('guest_ref')?.value || '';
    if (guestRef) headers['Cookie'] = `guest_ref=${guestRef}`;

    // 1) Resolve PlanV2: prefer provided graph_spec from client (refined), else build from steps
    const steps = Array.isArray(body?.workflow_data) ? body.workflow_data : [] as any[];
    let graph_spec = body?.graph_spec && typeof body.graph_spec === 'object' && Object.keys(body.graph_spec).length ? body.graph_spec : null;
    // Ensure graph_spec is JSON-serializable; otherwise, discard and rebuild from steps
    if (graph_spec) {
      try {
        // eslint-disable-next-line no-unused-expressions
        JSON.stringify(graph_spec);
      } catch (e) {
        console.warn('[API Route] /api/workflow/execute: non-serializable graph_spec from client; rebuilding from steps', e);
        graph_spec = null;
      }
    }
    if (!graph_spec) {
      let planResp: Response | null = null;
      try {
        planResp = await fetch(`${API_BASE}/v1/ai/planner/plan-from-steps`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            steps,
            // optional refine text and previous plan support
            previous_plan: body?.previous_graph_spec || undefined,
            refinement_request: body?.refinement_request || undefined,
          }),
          signal: AbortSignal.timeout(120000),
        });
      } catch (err: any) {
        if (err?.name === 'TimeoutError' && body?.previous_graph_spec) {
          console.warn('[API Route] /api/workflow/execute: plan-from-steps timed out; falling back to previous_graph_spec');
          graph_spec = body.previous_graph_spec;
        } else {
          throw err;
        }
      }

      if (!graph_spec && planResp) {
        const planText = await planResp.text();
        let planPayload: any;
        try { planPayload = JSON.parse(planText) } catch { planPayload = { message: planText } }
        if (!planResp.ok || !planPayload?.plan) {
          const errMsg = planPayload?.detail || planPayload?.error || 'Failed to build PlanV2';
          return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: planResp.status || 500 });
        }
        graph_spec = planPayload.plan;
      }
    }

    // 2) Compute dataset assets and run context (verified masks, exemplar, intent, step inputs)
    const toServerPath = (p?: any): string => {
      if (typeof p !== 'string' || !p) return '';
      try {
        if (p.startsWith('http')) return new URL(p).pathname;
      } catch {}
      return p;
    };
    const toStaticUri = (p?: any): string => {
      const sp = toServerPath(p);
      if (!sp) return '';
      if (typeof sp !== 'string') return '';
      if (sp.startsWith('/static/')) return `static://${sp.slice('/static/'.length)}`;
      if (sp.startsWith('static/')) return `static://${sp.slice('static/'.length)}`;
      return sp; // allow web path or full URL for remote
    };

    // Collect dataset assets: prefer mapping by source_media_id so verified masks match upscaled inputs
    const mediaMap: Record<string, string> = {};
    for (const st of steps as any[]) {
      const uploaded = Array.isArray(st?.uploaded_media) ? st.uploaded_media : [];
      for (const m of uploaded) {
        const hasUri = !!(m?.serverFilePath || m?.url);
        if (!hasUri) continue;
        const uri = toStaticUri(m.serverFilePath || m.url);
        const srcId = (m?.metadata && (m.metadata.source_media_id || m.metadata["source_media_id"])) || null;
        const key = (typeof srcId === 'string' && srcId.trim()) ? srcId.trim() : (m?.id || '').toString();
        if (key) {
          // Overwrite so later steps (e.g., Upscale) can replace originals for the same logical media
          mediaMap[key] = uri;
        }
      }
    }
    const dataset_assets = Object.entries(mediaMap)
      .map(([media_id, image_uri]) => ({ media_id, image_uri }))
      .filter(a => typeof a.media_id === 'string' && a.media_id && typeof a.image_uri === 'string' && a.image_uri);

    // Build verified masks mapping from selections, but ignore auto_mask-only paths without RLE.
    // Values: static:// URIs (string) or objects { mask_data, binary_mask_path? }
    const isAutoMask = (path?: string) => {
      if (!path) return false;
      try {
        const sp = toServerPath(path);
        return typeof sp === 'string' && sp.includes('/auto_mask/');
      } catch {
        return typeof path === 'string' && path.includes('/auto_mask/');
      }
    };
    const datasetIdSet = new Set(dataset_assets.map(a => String(a.media_id)));
    const verified_masks_by_media: Record<string, Array<string | { mask_data: any; binary_mask_path?: string }>> = {};
    for (const st of steps as any[]) {
      const sels = Array.isArray(st?.selections) ? st.selections : [];
      for (const sel of sels) {
        const midRaw = sel?.mediaId || sel?.media_id;
        const mid = typeof midRaw === 'number' ? String(midRaw) : String(midRaw || '');
        if (!mid || !datasetIdSet.has(mid)) continue; // ignore selections for unknown media
        const pRaw = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
        const p = toStaticUri(pRaw);
        const md = sel?.mask_data || sel?.selection_data?.mask_data;
        // Drop auto_mask-only paths without RLE override
        if (!md && isAutoMask(p)) continue;
        if (!verified_masks_by_media[mid]) verified_masks_by_media[mid] = [];
        if (md && typeof md === 'object') {
          const entry: { mask_data: any; binary_mask_path?: string } = { mask_data: md };
          if (p) entry.binary_mask_path = p;
          verified_masks_by_media[mid].push(entry);
        } else if (p) {
          if (!verified_masks_by_media[mid].includes(p)) verified_masks_by_media[mid].push(p);
        }
      }
    }

    // Prefer exemplar from media with highest number of verified masks
    let exemplar_image_uri = '';
    let exemplar_binary_mask_uri = '';
    let exemplar_mask_data: any = undefined;
    try {
      const counts = Object.entries(verified_masks_by_media || {})
        .map(([mid, arr]) => ({ mid, count: Array.isArray(arr) ? arr.length : 0 }))
        .filter(x => x.count > 0)
        .sort((a, b) => b.count - a.count);
      if (counts.length > 0) {
        const best = counts[0];
        const arr = (verified_masks_by_media as any)[best.mid] as Array<string | { mask_data?: any; binary_mask_path?: string }>;
        const first = Array.isArray(arr) ? arr[0] : undefined;
        if (first) {
          const img = mediaMap[best.mid];
          if (img) {
            exemplar_image_uri = img;
            if (typeof first === 'string') {
              exemplar_binary_mask_uri = toStaticUri(first);
            } else if (first && typeof first === 'object') {
              if (first.binary_mask_path) exemplar_binary_mask_uri = toStaticUri(first.binary_mask_path);
              if (!exemplar_binary_mask_uri && first.mask_data) exemplar_mask_data = first.mask_data;
            }
          }
        }
      }
    } catch {}
    // Fallback: try to set exemplar from the first selection found
    if (!exemplar_image_uri || !exemplar_binary_mask_uri) {
      outer: for (const st of steps as any[]) {
        const sels = Array.isArray(st?.selections) ? st.selections : [];
        for (const sel of sels) {
          const mid = sel?.mediaId || sel?.media_id;
          const mask = sel?.selection_data?.binary_mask_path || sel?.binary_mask_path || sel?.mask_path;
          if (mid && mask && mediaMap[mid]) {
            exemplar_image_uri = mediaMap[mid];
            exemplar_binary_mask_uri = toStaticUri(mask);
            exemplar_mask_data = sel?.mask_data || sel?.selection_data?.mask_data || undefined;
            break outer;
          }
        }
      }
    }

    // Determine target media IDs (exclude exemplar by default)
    let target_media_ids: string[] = [];
    try {
      const exemplarMid = Object.entries(mediaMap).find(([id, uri]) => uri === exemplar_image_uri)?.[0] || '';
      const candidateIds = Object.keys(verified_masks_by_media || {}).filter(mid => mid && mid !== exemplarMid);
      if (candidateIds.length > 0) {
        target_media_ids = candidateIds;
      } else {
        const batchStep = (steps as any[]).find(s => (s?.id === 'step_3_upload_batch') || (typeof s?.title === 'string' && s.title.toLowerCase().includes('remaining')));
        if (batchStep && Array.isArray(batchStep.uploaded_media)) {
          target_media_ids = batchStep.uploaded_media.map((m: any) => String(m?.id || '')).filter(Boolean);
        }
      }
    } catch {}

    // Extract Fill/Replace Background prompt from steps (parameters.prompt preferred, fallback to description)
    const getText = (v: any): string => (typeof v === 'string' ? v.trim() : '');
    let fillPrompt = '';
    try {
      for (const st of steps as any[]) {
        const ttl = getText(st?.title).toLowerCase();
        const sid = getText(st?.id);
        const isFill = (st?.component_type === 'button_action') && (
          ttl.includes('fill or replace background') || ttl.includes('fill background') || sid.includes('fill_background')
        );
        if (isFill) {
          const p = getText(st?.parameters?.prompt) || getText(st?.prompt) || getText(st?.description);
          if (p) { fillPrompt = p; break; }
        }
      }
    } catch {}

    // Collect per-step input values into a map for executor param resolution
    const step_input_values: Record<string, Record<string, string>> = {};
    try {
      for (const st of steps as any[]) {
        const sid = typeof st?.step_id === 'string' ? st.step_id : (typeof st?.id === 'string' ? st.id : '');
        if (!sid) continue;
        const params = (st && typeof st.parameters === 'object' && st.parameters) ? st.parameters as Record<string, string> : {} as Record<string, string>;
        if (Object.keys(params).length > 0) {
          step_input_values[sid] = params;
        }
      }
    } catch {}

    const run_ctx: any = {
      intent: body?.intent || 'Remove background from images',
      keep_selection: true,
      ...(exemplar_image_uri ? { exemplar_image_uri } : {}),
      ...(exemplar_binary_mask_uri ? { exemplar_binary_mask_uri } : {}),
      ...(exemplar_mask_data ? { exemplar_mask_data } : {}),
      ...(Object.keys(verified_masks_by_media).length ? { verified_masks_by_media } : {}),
      ...(Array.isArray(target_media_ids) && target_media_ids.length > 0 ? { target_media_ids } : {}),
      ...(fillPrompt ? { inpaint_prompt: fillPrompt } : {}),
      ...(Object.keys(step_input_values).length ? { step_input_values } : {}),
    };

    // 3) Execute orchestrator path synchronously using PlanV2 executor
    const execResp = await fetch(`${API_BASE}/v1/ai/planner/execute-plan-v2`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        plan: graph_spec,
        dataset_assets,
        run_ctx,
        workflow_id: body?.workflow_id,
        llm_model: body?.llm_model,
      }),
      signal: AbortSignal.timeout(600000), // allow long-running exec
    });
    const execText = await execResp.text();
    let execJson: any;
    try { execJson = JSON.parse(execText) } catch { execJson = { message: execText } }
    if (!execResp.ok || !execJson?.success) {
      const errMsg = execJson?.detail || execJson?.error || execJson?.message || 'Failed to execute workflow';
      return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: execResp.status || 500 });
    }

    // Transform final execution payload to WorkflowFullExecuteResponse
    if (execJson.success && Array.isArray(execJson.artifacts)) {
      const arts = execJson.artifacts as any[];
      const overall = true;

      // Auto-mask verification disabled in MVP: ignore any 'ui/verify_auto_masks' artifacts.
      try {
        // No-op: we intentionally skip inserting any verification step
      } catch (err) {
        console.error('[WorkflowExecute] Error in (disabled) verification handling:', err);
      }

      // Collect output media paths from execution step results
      const stepResults: any[] = [];
      // Heuristic extractor to collect URIs from various artifact shapes
      const collectUris = (a: any): string[] => {
        const uris: string[] = [];
        const push = (v: any) => {
          if (!v) return;
          if (typeof v === 'string') uris.push(v);
          else if (Array.isArray(v)) v.forEach(push);
        };
        try {
          if (a?.uri) push(a.uri);
          if (a?.uris) push(a.uris);
          if (a?.url) push(a.url);
          if (a?.urls) push(a.urls);
          if (a?.path) push(a.path);
          if (a?.paths) push(a.paths);
          if (Array.isArray(a?.outputs)) push(a.outputs);
          if (a?.metadata?.media) push(a.metadata.media);
        } catch {}
        return uris.filter(u => typeof u === 'string' && u);
      };
      const outputPaths: string[] = ([] as string[]).concat(...(arts || []).map(collectUris));
      const uniqueOutputPaths = Array.from(new Set(outputPaths.filter(Boolean)));

      // Helper: normalize to server-relative path for /static when a full URL is provided
      const toServerPath = (p: string): string => {
        try {
          if (!p) return '';
          if (p.startsWith('http')) return new URL(p).pathname;
          return p;
        } catch {
          return p;
        }
      };

      // Guess MIME type from extension
      const guessMime = (name: string): string => {
        const ext = (name.split('.').pop() || '').toLowerCase();
        switch (ext) {
          case 'jpg':
          case 'jpeg':
            return 'image/jpeg';
          case 'webp':
            return 'image/webp';
          case 'png':
          default:
            return 'image/png';
        }
      };

      // Convert static:// URIs to server web paths for the browser
      const staticToServerPath = (u: string): string => {
        if (!u) return u;
        if (u.startsWith('static://')) return '/static/' + u.slice('static://'.length);
        return u;
      };

      // Build frontend-consumable media items from a list of URIs
      const makeMediaItems = (uris: string[]) => uris.map((p, idx) => {
        const raw = String(p);
        const serverPath = staticToServerPath(toServerPath(raw));
        const fileName = serverPath.split('/').pop() || `output_${idx}.png`;
        const mime = guessMime(fileName);
        // Use full serverPath as a unique, stable ID to avoid React key collisions
        const uniqueId = serverPath;
        return {
          id: uniqueId,
          url: serverPath, // Next.js rewrites /static/* to backend
          name: fileName,
          type: mime,
          serverFilePath: serverPath,
          serverFileId: uniqueId,
          metadata: {},
        } as any;
      });
      const processedMedia = makeMediaItems(uniqueOutputPaths);

      // Prefer explicit ui/export artifacts produced by ExportNode(s)
      const exportsByStep: Record<string, any[]> = {};
      for (const a of arts) {
        try {
          if (a && a.type === 'ui/export' && a.metadata && typeof a.metadata.target_step_id === 'string') {
            const tsid = String(a.metadata.target_step_id);
            const mediaUris = Array.isArray(a.metadata.media) ? a.metadata.media.filter((u: any) => typeof u === 'string') : [];
            if (tsid && mediaUris.length > 0) {
              exportsByStep[tsid] = makeMediaItems(mediaUris);
            }
          }
        } catch {}
      }

      // Inject processed media into steps
      let finalSteps: any[] = Array.isArray(steps) ? JSON.parse(JSON.stringify(steps)) : [];
      if (finalSteps.length > 0) {
        // Apply explicit exports first
        for (const [sid, media] of Object.entries(exportsByStep)) {
          const idx = finalSteps.findIndex((s: any) => (s?.id === sid) || (s?.step_id === sid));
          if (idx >= 0) {
            finalSteps[idx] = { ...finalSteps[idx], uploaded_media: media };
          }
        }

        // Fallback heuristics only if there is no explicit export for that step
        let dlIndex = finalSteps.findIndex((s: any) =>
          (typeof s?.id === 'string' && s.id === 'step_7_download_images') ||
          (typeof s?.step_id === 'string' && s.step_id === 'step_7_download_images') ||
          (typeof s?.title === 'string' && s.title.toLowerCase().includes('download')) ||
          (s?.component_type === 'download')
        );
        if (dlIndex < 0) dlIndex = finalSteps.length - 1; // Fallback to last step

        const dlStep = finalSteps[dlIndex] || {};
        // Helper to dedupe by server path/id
        const dedupeMedia = (items: any[]) => {
          const seen = new Set<string>();
          const out: any[] = [];
          for (const it of items || []) {
            const key = String(it?.serverFilePath || it?.id || it?.url || '');
            if (key && !seen.has(key)) { seen.add(key); out.push(it); }
          }
          return out;
        };
        const expectedTargetCount = (() => {
          try {
            const exemplarMid = Object.entries(mediaMap).find(([id, uri]) => uri === exemplar_image_uri)?.[0] || '';
            const candidateIds = Object.keys(verified_masks_by_media || {}).filter(mid => mid && mid !== exemplarMid);
            if (candidateIds.length > 0) return candidateIds.length;
          } catch {}
          return processedMedia.length; // fallback best-effort
        })();
        const explicitExport = exportsByStep[dlStep?.id] || exportsByStep[dlStep?.step_id] || null;
        if (explicitExport) {
          const merged = dedupeMedia([...(explicitExport || []), ...processedMedia]);
          finalSteps[dlIndex] = {
            ...dlStep,
            component_type: 'download',
            uploaded_media: merged.length >= Math.min(expectedTargetCount, processedMedia.length) ? merged : processedMedia,
          } as any;
        } else {
          finalSteps[dlIndex] = {
            ...dlStep,
            component_type: 'download',
            uploaded_media: processedMedia,
          } as any;
        }

        // Also inject processed media into the likely review/editor step immediately after removal
        const findRemoveIdx = (): number => {
          let idx = finalSteps.findIndex((s: any) => typeof s?.id === 'string' && s.id === 'step_6_remove_backgrounds');
          if (idx >= 0) return idx;
          idx = finalSteps.findIndex((s: any) => typeof s?.title === 'string' && s.title.toLowerCase().includes('remove background'));
          if (idx >= 0) return idx;
          // Heuristic: find a button_action near the end with no selections and no uploaded_media
          idx = finalSteps.findIndex((s: any) => s?.component_type === 'button_action' && (!Array.isArray(s?.selections) || s.selections.length === 0));
          return idx;
        };
        const remIdx = findRemoveIdx();
        if (remIdx >= 0) {
          const reviewIdx = finalSteps.findIndex((s: any, i: number) => i > remIdx && (
            s?.requires_editor_input === true ||
            (typeof s?.title === 'string' && (s.title.toLowerCase().includes('review') || s.title.toLowerCase().includes('edit') || s.title.toLowerCase().includes('refine')))
          ));
          if (reviewIdx > remIdx) {
            const reviewStep = finalSteps[reviewIdx] || {};
            const explicitReviewExport = exportsByStep[reviewStep?.id] || exportsByStep[reviewStep?.step_id] || null;
            if (explicitReviewExport) {
              const mergedReview = dedupeMedia([...(explicitReviewExport || []), ...processedMedia]);
              finalSteps[reviewIdx] = {
                ...reviewStep,
                uploaded_media: mergedReview,
              } as any;
            } else {
              finalSteps[reviewIdx] = {
                ...reviewStep,
                uploaded_media: processedMedia,
              } as any;
            }
          }
        }
      }

      const out = {
        success: overall,
        message: overall ? 'Workflow executed successfully' : 'Workflow execution failed',
        steps: finalSteps,
        execution_results: stepResults,
        graph_spec: graph_spec,
      };
      return NextResponse.json(out, { status: overall ? 200 : 500 });
    }

    const errMsg = execJson.error || execJson.detail || 'Failed to execute workflow';
    return NextResponse.json({ success: false, message: errMsg, error: errMsg }, { status: 500 });
  } catch (error: any) {
    // Bubble up a clearer message; 400 for malformed client payload
    const msg = typeof error?.message === 'string' ? error.message : 'Invalid JSON in request body';
    console.error('[API Route] /api/workflow/execute error:', error);
    return NextResponse.json({ success: false, message: msg, error: msg }, { status: 400 });
  }
}
