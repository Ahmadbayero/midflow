import { generateWorkflow, saveWorkflow } from '@/services/workflowService'
import type { SavedWorkflow } from '@/services/workflowService'
import type { Step } from '@/types/workflow'

/**
 * Create a workflow from a freeform task string by generating steps then saving.
 * Returns the saved workflow so callers can decide navigation or further actions.
 */
export async function createWorkflowFromTask(task: string): Promise<SavedWorkflow> {
  const trimmed = task.trim()
  if (!trimmed) throw new Error('Task cannot be empty')

  // 1) Generate steps
  const gen = await generateWorkflow(trimmed)
  if (!gen.success || !gen.steps || gen.steps.length === 0) {
    throw new Error(gen.error || gen.message || 'Failed to generate workflow steps')
  }

  // 2) Save workflow with structured request; uploads are deferred
  const saved = await saveWorkflow({
    name: trimmed,
    request: { user_request: trimmed, refinement_requests: [] },
    steps: gen.steps as Step[],
    graph_spec: (gen as any).graph_spec || {},
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to save workflow')
  return saved
}

/**
 * Convenience wrapper to create a workflow then navigate to its page.
 * Pass in a navigation function (e.g., router.push) to keep this module framework-agnostic.
 */
export async function createWorkflowAndNavigate(task: string, navigate: (path: string) => void) {
  const saved = await createWorkflowFromTask(task)
  navigate(`/workflows/${saved.id}`)
}
