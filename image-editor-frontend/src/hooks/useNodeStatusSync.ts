'use client'

import { useEffect } from 'react'
import { useWorkflowStore } from '@/stores/workflowStore'
import type { Step } from '@/types/workflow'

/**
 * Keeps stepNodeMap in sync with current steps and graphSpec metadata.
 * - Initializes identity mapping step.id -> [step.id]
 * - Merges in mappings derived from graphSpec nodes' metadata (ui_step_id/target_step_id)
 */
export function useNodeStatusSync(steps: Step[], graphSpec: any) {
  const stepNodeMap = useWorkflowStore(s => s.stepNodeMap)
  const setStepNodeMap = useWorkflowStore(s => s.setStepNodeMap)

  // Ensure default identity mapping when steps change
  useEffect(() => {
    if (!steps || steps.length === 0) return
    try {
      const currentMap = stepNodeMap || {}
      const nextMap: Record<string, string[]> = { ...currentMap }
      let changed = false
      for (const s of steps) {
        if (!nextMap[s.id] || nextMap[s.id].length === 0) {
          nextMap[s.id] = [s.id]
          changed = true
        }
      }
      if (changed) setStepNodeMap(nextMap)
    } catch {}
  }, [steps, stepNodeMap, setStepNodeMap])

  // Derive step->node mapping from graphSpec metadata
  useEffect(() => {
    if (!graphSpec || !steps || steps.length === 0) return
    try {
      const nodes: any[] = Array.isArray((graphSpec as any)?.graph?.nodes)
        ? (graphSpec as any).graph.nodes
        : (Array.isArray((graphSpec as any)?.nodes) ? (graphSpec as any).nodes : [])
      if (!Array.isArray(nodes) || nodes.length === 0) return
      const candidateMap: Record<string, string[]> = {}
      for (const n of nodes) {
        const nid = String(n?.id ?? n?.node_id ?? '')
        if (!nid) continue
        const meta = (n?.metadata ?? n?.meta ?? {}) as any
        const sidRaw = meta?.ui_step_id ?? meta?.target_step_id ?? meta?.step_id ?? n?.step_id ?? n?.target_step_id
        const sid = sidRaw ? String(sidRaw) : ''
        if (!sid) continue
        // Only map to known steps
        if (!steps.find(s => s.id === sid)) continue
        if (!candidateMap[sid]) candidateMap[sid] = []
        if (!candidateMap[sid].includes(nid)) candidateMap[sid].push(nid)
      }
      if (Object.keys(candidateMap).length > 0) {
        const prevMap = stepNodeMap || {}
        const merged: Record<string, string[]> = { ...prevMap }
        let hasChange = false
        for (const [sid, list] of Object.entries(candidateMap)) {
          const existingSet = new Set<string>(merged[sid] || [])
          let sidChanged = false
          for (const nid of list) {
            if (!existingSet.has(nid)) {
              existingSet.add(nid)
              sidChanged = true
            }
          }
          if (sidChanged || !(sid in merged)) {
            merged[sid] = Array.from(existingSet)
            hasChange = true
          }
        }
        if (hasChange) setStepNodeMap(merged)
      }
    } catch (e) {
      console.warn('[useNodeStatusSync] Failed to derive step-node map from graphSpec:', e)
    }
  }, [graphSpec, steps, stepNodeMap, setStepNodeMap])
}
