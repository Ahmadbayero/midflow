# Workflow Validation System Fix

## Problem Summary

The validation system was reading **stale selections** from previous workflow sessions, causing false blockers that prevented workflow execution even after users made fresh selections.

### Root Causes:
1. **Stale Data in Database**: When workflows were loaded from the database, `step.selections` contained old `mediaId` references from previous sessions
2. **No Cleanup on Load**: The system cleared `stepUploadedMediaFiles` on workflow load but didn't clean up corresponding selections
3. **Premature Validation**: Auto-validation was triggering immediately during initial workflow load before the state settled

## Solution Implemented

### 1. Filter Stale Selections in Validation Logic
**File**: `image-editor-frontend/src/hooks/useWorkflowValidation.ts`

- Added `allCurrentMediaIds` set to track all currently uploaded media across all steps
- Filter out selections with `mediaId` values not in the current upload pool
- Added debug logging to identify and warn about stale selection references
- Both in `buildStepContexts()` and when sending data to the validation API

**Key Changes**:
```typescript
// Build a set of ALL currently uploaded media IDs
const allCurrentMediaIds = new Set<string>();
Object.values(stepUploadedMediaFiles || {}).forEach(mediaMap => {
  Object.keys(mediaMap || {}).forEach(id => allCurrentMediaIds.add(id));
});

// Filter out stale selections
const validSelections = rawSelections.filter((sel: any) => {
  const mid = sel?.mediaId;
  if (!mid) return true; // Keep selections without mediaId (legacy/generic)
  const isValid = allCurrentMediaIds.has(mid);
  if (!isValid) {
    console.warn(`Filtering out stale selection with mediaId "${mid}"`);
  }
  return isValid;
});
```

### 2. Clean Up Stale Selections on Workflow Load
**File**: `image-editor-frontend/src/stores/workflowStore.ts`

- Added cleanup logic in `loadInitialWorkflow()` to remove selections with mediaIds
- Since `stepUploadedMediaFiles` is cleared on load, any existing selections are stale
- Clears both `selections` and `preloaded_editor_selections` arrays

**Key Changes**:
```typescript
// Clean up stale selections from loaded steps
const cleanedSteps = data.steps.map(step => {
  if (!step.selections || step.selections.length === 0) return step;
  
  const hasMediaIds = step.selections.some((sel: any) => !!sel?.mediaId);
  if (hasMediaIds) {
    console.log(`Clearing ${step.selections.length} stale selections from step "${step.id}"`);
    return { ...step, selections: [], preloaded_editor_selections: [] };
  }
  return step;
});
```

### 3. Improved Validation Trigger Logic
**File**: `image-editor-frontend/src/app/workflows/[workflowId]/page.tsx`

- Added `workflowReadyForValidationRef` flag to track when workflow is ready for validation
- Validation only triggers after a 500ms settling period post-initialization
- Increased debounce delay from 1s to 1.5s to reduce excessive LLM calls
- Prevents validation from running during initial workflow load

**Key Changes**:
```typescript
// Mark workflow as ready for validation after initial load completes
useEffect(() => {
  if (steps.length > 0 && (initialRequest || currentRequest) && hasInitializedRef.current) {
    const timer = setTimeout(() => {
      workflowReadyForValidationRef.current = true;
      console.log('[Workflow] Workflow ready for auto-validation');
    }, 500);
    return () => clearTimeout(timer);
  }
}, [steps.length, initialRequest, currentRequest]);

// In validation effect:
if (!workflowReadyForValidationRef.current) {
  return; // Skip validation until workflow is ready
}
```

## Validation Flow (Fixed)

### On Workflow Load:
1. ✅ `loadInitialWorkflow()` clears `stepUploadedMediaFiles`
2. ✅ Stale selections with mediaIds are removed from steps
3. ✅ Workflow loads with clean state
4. ✅ Auto-validation is delayed until state settles (500ms)

### After User Uploads Media:
1. ✅ Media added to `stepUploadedMediaFiles[stepId]`
2. ✅ State change triggers debounced validation (1.5s delay)
3. ✅ Validation filters selections to current media pool
4. ✅ Only current media selections are validated

### After User Makes Selection:
1. ✅ User opens editor and makes selection
2. ✅ Selection saved with current `mediaId` in step.selections
3. ✅ State change triggers debounced validation
4. ✅ Validation sees fresh selection matching uploaded media
5. ✅ No false blockers - workflow can execute

## Expected Behavior

### ✅ On Opening Workflow:
- No false blockers about "different image mediaId"
- Only shows "no files uploaded" if no media present
### ✅ After Uploading Image:
- Clears any blockers related to missing media
- May show optional selection prompts if step requires editor input

### ✅ After Making Selection:
- Selection is validated against currently uploaded media
- Execute button enables when all required steps are valid
- No stale mediaId errors

### 4. Prevent Validation During and After Execution
**File**: `image-editor-frontend/src/app/workflows/[workflowId]/page.tsx`

Added checks to prevent unnecessary validation calls:
{{ ... }}
- Skip the immediate auto-validation after successful execution using `skipNextValidationRef`
- Clear validation result after successful execution (warnings no longer relevant)

**Key Changes**:
```typescript
// Skip auto-validation during execution
if (isExecuting) {
  console.log('[Workflow] Skipping auto-validation during execution');
  return;
}

// Skip one cycle after successful execution
if (skipNextValidationRef.current) {
  console.log('[Workflow] Skipping auto-validation after successful execution');
  skipNextValidationRef.current = false;
  return;
}

// After successful execution:
clearValidation();
skipNextValidationRef.current = true;
```

## Validation Flow (After All Fixes)

### On Workflow Load:
1. ✅ `loadInitialWorkflow()` clears `stepUploadedMediaFiles`
2. ✅ Stale selections with mediaIds are removed from steps
3. ✅ Workflow loads with clean state
4. ✅ Auto-validation is delayed until state settles (500ms)

### After User Uploads Media:
1. ✅ Media added to `stepUploadedMediaFiles[stepId]`
2. ✅ State change triggers debounced validation (1.5s delay)
3. ✅ Validation filters selections to current media pool
4. ✅ Only current media selections are validated

### After User Makes Selection:
1. ✅ User opens editor and makes selection
2. ✅ Selection saved with current `mediaId` in step.selections
3. ✅ State change triggers debounced validation
4. ✅ Validation sees fresh selection matching uploaded media
5. ✅ No false blockers - workflow can execute

### On Execute Workflow:
1. ✅ Manual validation runs before execution
2. ✅ Auto-validation skipped during execution
3. ✅ Execution completes, all steps marked as complete
4. ✅ Validation result cleared
5. ✅ Auto-validation skipped for one cycle after execution
6. ✅ No confusing post-execution warnings

## Expected Behavior

### ✅ On Opening Workflow:
- No false blockers about "different image mediaId"
- Only shows "no files uploaded" if no media present
- Auto-validation delayed until state settles

### ✅ After Uploading Image:
- Clears any blockers related to missing media
- May show optional selection prompts if step requires editor input

### ✅ After Making Selection:
- Selection is validated against currently uploaded media
- Execute button enables when all required steps are valid
- No stale mediaId errors

### ✅ During Execution:
- Manual validation runs once at start
- Auto-validation paused during execution
- No duplicate validation calls

### ✅ After Successful Execution:
- All steps marked as complete
- Validation warnings cleared
- Auto-validation paused for one cycle
- Download step should activate (if processed media returned)

## Debug Logging

Enhanced logging to help diagnose issues:
- `[useWorkflowValidation] stepUploadedMediaFiles snapshot` - Shows current upload state
- `[useWorkflowValidation] Found stale selection mediaIds` - Lists any stale references
- `[useWorkflowValidation] Filtering out stale selection` - Individual stale selection warnings
- `[WorkflowStore] Clearing stale selections from step` - Cleanup on workflow load
- `[Workflow] Workflow ready for auto-validation` - When auto-validation is enabled
- `[Workflow] Skipping auto-validation during execution` - Validation paused during execution
- `[Workflow] Skipping auto-validation after successful execution` - Post-execution pause
- `[Workflow] Marked steps as completed` - Lists all completed step IDs after execution
- `[Workflow] Updated stepUploadedMediaFiles` - Shows steps with uploaded media after execution

### 5. Fixed Download Step Activation After Execution
**File**: `image-editor-frontend/src/app/workflows/[workflowId]/page.tsx`

**Problem**: Download step (and other steps) stayed disabled after successful execution because:
1. After execution, all steps were manually marked complete
2. The node-status effect recalculated `completedSteps` based on `nodeStatusById`
3. Steps with `undefined` node status were removed from `completedSteps`
4. This caused the sequential disable logic to disable all subsequent steps

**Solution**: Preserve manually completed steps when node status is undefined:

```typescript
const allSuccess = ids.every(nid => nodeStatusById?.[nid] === 'success' || nodeStatusById?.[nid] === 'skipped');
const anyUndefined = ids.some(nid => nodeStatusById?.[nid] === undefined);

if (allSuccess) {
  next.add(s.id);
} else if (anyUndefined && completedSteps.has(s.id)) {
  // Preserve manually completed steps when node status is undefined
  next.add(s.id);
  console.log(`[completedSteps effect] Preserving manually completed step "${s.id}" (node status undefined)`);
}
```

### 6. Updated Validation Agent Prompt
**File**: `packages/ai/agents/validation_agent.py`

Rewrote the system prompt to align with frontend changes:

**Key Updates**:
- **Trust Pre-sanitized Data**: Agent now knows frontend has filtered stale selections
- **No MediaId Consistency Checks**: Agent doesn't check mediaId mismatches (frontend handles this)
- **Focus on Semantic Validation**: Check for missing required inputs, not data consistency
- **Optional Steps Never Block**: Steps marked "Optional" should add suggestions, not blockers
- **Prefer Allowing Execution**: When unsure, allow execution (user can retry)

**New Guidelines**:
```python
**Important Notes:**
- **Pre-sanitized Data**: The frontend has already filtered out stale/invalid selections
- **Trust the Data**: Do NOT validate mediaId consistency
- **DO NOT block on mediaId mismatches** - the frontend filters these out

**Blocker Rules:**
- Only include blockers that PREVENT execution from succeeding
- DO NOT block on mediaId mismatches - frontend handles this
- Focus on missing required inputs (media, selections, parameters)
- Optional steps should NEVER block - add suggestions instead
```

## Testing Checklist

- [ ] Open workflow from dashboard → No false blockers
- [ ] Upload image in step 1 → "No files uploaded" blocker clears
- [ ] Open editor, make selection, confirm → No "different image" errors
- [ ] Execute button enables when workflow is ready
- [ ] Click execute → Only ONE validation call (no duplicates)
- [ ] After successful execution → No validation warnings shown
- [ ] Download step activates when processed media is returned
- [ ] Selections persist correctly when switching between media files
- [ ] Validation runs after user actions (not during initial load)
- [ ] Optional selection steps don't block execution (suggestions only)
