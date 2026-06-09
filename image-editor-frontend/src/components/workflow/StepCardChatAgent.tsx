import React from 'react'
import type { ChatAgentMessage, ChatAgentStepChange, Step } from '@/types/workflow'

type StepCardChatAgentProps = {
  step: Step
  isBusy?: boolean
  error?: string | null
  onSubmitMessage: (message: string) => void
  onApplyDraft: () => void
  onDiscardDraft: () => void
}

function formatFieldLabel(changeKey: string, fallback: string): string {
  if (fallback && fallback.trim()) return fallback
  if (changeKey === 'text') return 'Script'
  if (changeKey === 'prompt') return 'Prompt'
  if (changeKey === 'advanced_defaults') return 'Advanced defaults'
  return changeKey
}

function renderPreviewValue(value: string): React.ReactNode {
  const normalized = String(value || '').trim()
  if (!normalized) {
    return <span style={{ color: 'var(--editor-text-muted)' }}>Empty</span>
  }
  return (
    <pre
      className="whitespace-pre-wrap break-words text-xs leading-5 font-normal"
      style={{ color: 'var(--editor-text-secondary)', fontFamily: 'inherit' }}
    >
      {normalized}
    </pre>
  )
}

export function StepCardChatAgent({
  step,
  isBusy = false,
  error,
  onSubmitMessage,
  onApplyDraft,
  onDiscardDraft,
}: StepCardChatAgentProps): React.ReactElement {
  const [message, setMessage] = React.useState('')
  const messages = React.useMemo(() => {
    return Array.isArray(step.chat_messages) ? (step.chat_messages as ChatAgentMessage[]) : []
  }, [step.chat_messages])
  const draft = step.chat_agent_draft || null
  const changes = Array.isArray(draft?.changes) ? (draft?.changes as ChatAgentStepChange[]) : []

  React.useEffect(() => {
    setMessage('')
  }, [step.id])

  const handleSubmit = () => {
    const trimmed = message.trim()
    if (!trimmed || isBusy) return
    onSubmitMessage(trimmed)
    setMessage('')
  }

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Scrollable messages + draft */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-4">
        <div className="space-y-3 pr-1">
            {messages.length === 0 ? (
              <div className="rounded-xl px-3 py-3 text-sm" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-muted)' }}>
                Start the conversation with a rewrite request like "turn this into a sci-fi heist trailer with a darker voiceover and faster pacing."
              </div>
            ) : (
              messages.map((item, index) => {
                const isUser = item.role === 'user'
                return (
                  <div key={`${item.role}-${index}-${item.created_at || ''}`} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className="max-w-[88%] rounded-2xl px-3 py-2.5"
                      style={{
                        background: isUser ? 'var(--editor-accent-subtle)' : 'var(--editor-bg-tertiary)',
                        border: `1px solid ${isUser ? 'color-mix(in srgb, var(--editor-accent) 20%, var(--editor-border))' : 'var(--editor-border)'}`,
                      }}
                    >
                      <div className="mb-1 text-[10px] uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
                        {isUser ? 'You' : 'Agent'}
                      </div>
                      <div className="text-sm whitespace-pre-wrap break-words" style={{ color: 'var(--editor-text-primary)' }}>
                        {item.content}
                      </div>
                    </div>
                  </div>
                )
              })
            )}

            {/* Draft preview rendered as an agent message in the chat flow */}
            {draft ? (
              <div className="flex justify-start">
                <div
                  className="w-full rounded-2xl px-3 py-2.5 space-y-3"
                  style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}
                >
                  <div className="mb-1 text-[10px] uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>Agent</div>
                  <div className="text-sm" style={{ color: 'var(--editor-text-primary)' }}>
                    {draft.assistant_message || `Review ${changes.length} downstream step proposal${changes.length === 1 ? '' : 's'} before applying.`}
                  </div>

                  {changes.length === 0 ? (
                    <div className="rounded-xl px-3 py-3 text-sm" style={{ background: 'var(--editor-bg-secondary)', color: 'var(--editor-text-muted)' }}>
                      No supported downstream prompt fields changed in this draft.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {changes.map((change) => (
                        <div key={change.step_id} className="rounded-2xl p-3 space-y-3" style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}>
                          <div>
                            <div className="text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>{change.step_title}</div>
                            <div className="text-[11px] mt-0.5" style={{ color: 'var(--editor-text-muted)' }}>{change.step_id}</div>
                          </div>
                          <div className="space-y-3">
                            {change.fields.map((field) => (
                              <div key={`${change.step_id}-${field.key}`} className="space-y-2">
                                <div className="text-xs font-medium uppercase tracking-[0.18em]" style={{ color: 'var(--editor-text-muted)' }}>
                                  {formatFieldLabel(field.key, field.label)}
                                </div>
                                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
                                  <div className="rounded-xl p-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
                                    <div className="mb-2 text-[11px] uppercase tracking-[0.16em]" style={{ color: 'var(--editor-text-muted)' }}>Before</div>
                                    {renderPreviewValue(field.before)}
                                  </div>
                                  <div className="rounded-xl p-3" style={{ background: 'color-mix(in srgb, var(--editor-accent-subtle) 85%, var(--editor-bg-secondary))', border: '1px solid color-mix(in srgb, var(--editor-accent) 20%, var(--editor-border))' }}>
                                    <div className="mb-2 text-[11px] uppercase tracking-[0.16em]" style={{ color: 'var(--editor-text-muted)' }}>After</div>
                                    {renderPreviewValue(field.after)}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={onDiscardDraft}
                      disabled={isBusy}
                      className="editor-btn-secondary px-4 py-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Discard draft
                    </button>
                    <button
                      type="button"
                      onClick={onApplyDraft}
                      disabled={isBusy || changes.length === 0}
                      className="editor-btn-primary px-4 py-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Apply changes
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

        {error ? (
          <div className="rounded-xl px-3 py-2 text-sm" style={{ background: 'rgba(127, 29, 29, 0.18)', color: '#fca5a5', border: '1px solid rgba(248, 113, 113, 0.22)' }}>
            {error}
          </div>
        ) : null}
      </div>

      {/* Fixed bottom input */}
      <div className="shrink-0 relative">
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Describe the new story, tone, scenes, or script you want across the steps below…"
          className="w-full min-h-[110px] rounded-2xl px-3 py-3 text-sm resize-none focus:outline-none pb-6"
          style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-primary)', border: '1px solid var(--editor-border)' }}
          disabled={isBusy}
        />
        <button
          type="button"
          onClick={handleSubmit}
          disabled={isBusy || !message.trim()}
          className="editor-btn-primary absolute bottom-3 right-3 px-4 py-2 text-sm disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Draft changes
        </button>
      </div>
    </div>
  )
}
