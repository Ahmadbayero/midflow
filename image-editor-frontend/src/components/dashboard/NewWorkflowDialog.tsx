'use client'

import React from 'react';
import { Loader2, ArrowRight, X } from 'lucide-react';
import { GlowingEffect } from '@/components/ui/glowing-effect';
import { MANUAL_TOOL_PRESETS, type ManualToolKind, isCompatibleToolSequence } from '@/services/workflowActions'

interface NewWorkflowDialogProps {
  open: boolean;
  newTask: string;
  creating: boolean;
  onOpenChange: (open: boolean) => void;
  onTaskChange: (task: string) => void;
  onConfirm: () => void;
  onConfirmWithTools?: (tools: ManualToolKind[]) => void;
}

export function NewWorkflowDialog({
  open,
  newTask,
  creating,
  onOpenChange,
  onTaskChange,
  onConfirm,
  onConfirmWithTools,
}: NewWorkflowDialogProps) {
  if (!open) return null;

  const [selectedTools, setSelectedTools] = React.useState<ManualToolKind[]>([])
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)

  // Palette: hide 'Editor' and 'Download' from the composer tool list
  const filteredToolPresets = React.useMemo(() => {
    return MANUAL_TOOL_PRESETS.filter((t) => t.kind !== 'editor' && (t as any).kind !== 'download')
  }, [])

  const canCreate = React.useMemo(() => {
    const hasText = !!newTask.trim()
    if (selectedTools.length === 0) return hasText && !creating
    return isCompatibleToolSequence(selectedTools) && !creating
  }, [newTask, creating, selectedTools])

  const incompatibility = React.useMemo(() => {
    if (selectedTools.length === 0) return ''
    return isCompatibleToolSequence(selectedTools) ? '' : 'Selected tools are not compatible in this order.'
  }, [selectedTools])

  const addTool = (kind: ManualToolKind) => {
    setSelectedTools((prev) => [...prev, kind])
  }

  const removeToolAt = (index: number) => {
    setSelectedTools((prev) => prev.filter((_, i) => i !== index))
  }

  const onToolDragStart = (e: React.DragEvent, kind: ManualToolKind) => {
    e.dataTransfer.setData('text/plain', kind)
    e.dataTransfer.effectAllowed = 'copyMove'
  }

  const onTextareaDrop = (e: React.DragEvent) => {
    try {
      const kind = e.dataTransfer.getData('text/plain') as ManualToolKind
      if (!kind) return
      const label = MANUAL_TOOL_PRESETS.find((t) => t.kind === kind)?.label || kind
      const el = textareaRef.current
      if (!el) return
      e.preventDefault()
      const start = el.selectionStart || 0
      const end = el.selectionEnd || 0
      const before = newTask.slice(0, start)
      const after = newTask.slice(end)
      const insertion = `[${label}] `
      const next = `${before}${insertion}${after}`
      onTaskChange(next)
      requestAnimationFrame(() => {
        const pos = start + insertion.length
        try { el.setSelectionRange(pos, pos) } catch {}
      })
    } catch {}
  }

  const onTextareaDragOver = (e: React.DragEvent) => {
    e.preventDefault()
  }

  const onComposerDrop = (e: React.DragEvent, targetIndex: number | null) => {
    const payload = e.dataTransfer.getData('text/plain')
    if (!payload) return
    e.preventDefault()
    let kind: ManualToolKind | null = null
    let fromIndex: number | null = null
    if (payload.includes('|')) {
      const [k, idxRaw] = payload.split('|')
      kind = k as ManualToolKind
      fromIndex = Number(idxRaw)
      if (!Number.isFinite(fromIndex)) fromIndex = null
    } else {
      kind = payload as ManualToolKind
    }
    if (!kind) return

    setSelectedTools((prev) => {
      const arr = [...prev]
      if (fromIndex != null && fromIndex >= 0 && fromIndex < arr.length) {
        const [moved] = arr.splice(fromIndex, 1)
        const insertAt = targetIndex == null ? arr.length : Math.max(0, Math.min(arr.length, targetIndex))
        arr.splice(insertAt, 0, moved as ManualToolKind)
        return arr
      }
      const insertAt = targetIndex == null ? arr.length : Math.max(0, Math.min(arr.length, targetIndex))
      arr.splice(insertAt, 0, kind)
      return arr
    })
  }

  const onComposerDragOver = (e: React.DragEvent) => {
    e.preventDefault()
  }

  const onSelectedDragStart = (e: React.DragEvent, idx: number) => {
    const k = selectedTools[idx]
    e.dataTransfer.setData('text/plain', `${k}|${idx}`)
    e.dataTransfer.effectAllowed = 'move'
  }

  const handleConfirm = () => {
    if (creating) return
    if (selectedTools.length > 0 && onConfirmWithTools) {
      onConfirmWithTools(selectedTools)
      return
    }
    onConfirm()
  }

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
            {/* <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
              Tell me what you want to create in details so our prompts agent can help you get started
            </p> */}
          </div>

          {/* Input */}
          <div className="px-6">
            <div className="relative">
              <textarea
                ref={textareaRef}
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
                onDrop={onTextareaDrop}
                onDragOver={onTextareaDragOver}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (!creating && canCreate) handleConfirm();
                  }
                  if (e.key === 'Escape') {
                    onOpenChange(false);
                  }
                }}
              />
            </div>
          </div>

          {/* Footer: Tool composer + actions */}
          <div 
            className="px-5 pt-3 pb-4 flex flex-col gap-3"
            style={{ borderTop: '1px solid var(--editor-border)' }}
          >
            {/* Tool palette */}
            <div className="flex flex-col gap-2">
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Tools</div>
              <div className="flex flex-wrap gap-2">
                {filteredToolPresets.map((t) => (
                  <button
                    key={t.kind}
                    type="button"
                    draggable={!creating}
                    onDragStart={(e) => onToolDragStart(e, t.kind)}
                    onClick={() => addTool(t.kind)}
                    disabled={creating}
                    className="px-2.5 py-1.5 rounded-lg text-xs transition-colors border"
                    style={{
                      background: 'var(--editor-bg-tertiary)',
                      borderColor: 'var(--editor-border)',
                      color: 'var(--editor-text-primary)'
                    }}
                    title={t.description}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Selected sequence (droppable/reorderable) */}
            <div className="flex flex-col gap-1">
              <div className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Selected tools (drag to reorder)</div>
              <div
                className="min-h-[40px] rounded-lg p-2 flex items-center gap-2 flex-wrap"
                onDrop={(e) => onComposerDrop(e, null)}
                onDragOver={onComposerDragOver}
                style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}
              >
                {selectedTools.length === 0 && (
                  <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Drag tools here or click any tool above to add it</span>
                )}
                {selectedTools.map((k, idx) => (
                  <div
                    key={`${k}-${idx}`}
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-xs border cursor-move"
                    style={{ background: 'var(--editor-bg-secondary)', borderColor: 'var(--editor-border)', color: 'var(--editor-text-primary)' }}
                    draggable={!creating}
                    onDragStart={(e) => onSelectedDragStart(e, idx)}
                    onDrop={(e) => onComposerDrop(e, idx)}
                    onDragOver={onComposerDragOver}
                    title={MANUAL_TOOL_PRESETS.find(t => t.kind === k)?.description || k}
                  >
                    <span>{MANUAL_TOOL_PRESETS.find(t => t.kind === k)?.label || k}</span>
                    <button
                      type="button"
                      className="ml-1 p-0.5 rounded hover:opacity-80"
                      onClick={() => removeToolAt(idx)}
                      aria-label="Remove tool"
                      title="Remove"
                      style={{ color: 'var(--editor-text-muted)' }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
              {!!incompatibility && (
                <div className="text-xs" style={{ color: 'var(--editor-error)' }}>{incompatibility}</div>
              )}
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-3">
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
                  background: canCreate
                    ? 'var(--editor-text-primary)'
                    : 'var(--editor-bg-tertiary)',
                  color: canCreate
                    ? 'var(--editor-bg-primary)'
                    : 'var(--editor-text-muted)',
                  cursor: canCreate ? 'pointer' : 'not-allowed',
                }}
                onClick={handleConfirm}
                disabled={!canCreate}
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
    </div>
  );
}
