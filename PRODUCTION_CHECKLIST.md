# MidFlow Production Readiness Checklist

Last updated: Dec 5, 2025

> **Note:** Items marked ✅ were verified via TEST_WORKFLOWS.md scenarios

## Step Types Testing

### Upload Step ✅
- [x] Single image upload works
- [x] Multiple image upload (2-8 images) works
- [x] Drag-and-drop works
- [x] File type validation (reject non-images)
- [x] Large file handling (>10MB)
- [x] Upload progress indicator displays correctly
- [x] Uploaded images display in step card
- [x] Delete uploaded file works
- [x] Uploads persist after page reload

### Generate Step (Text-to-Image) ✅
- [x] Single prompt generation works
- [x] Multi-line prompt (batch) generation works
- [x] Provider picker shows Replicate
- [x] Model picker shows available models (seedream-4 default)
- [x] Generated images display in step card
- [x] Loading state shows correctly
- [x] Error state shows and allows retry
- [x] Credits deducted correctly (2 per image)

### Style Step (Image-to-Image) ✅
- [x] Requires upload step to be completed first
- [x] Transforms uploaded images based on prompt
- [x] init_image_uri passed correctly to model
- [x] Provider/model pickers work
- [x] Before/After preview shows original → styled
- [x] Works with multiple uploaded images
- [x] "Add X to image" requests use style step (arranger fixed & tested Dec 5)

### Blend Step ✅
- [x] Requires multiple images from previous step
- [x] Combines images into single composite
- [x] Uses correct model (seedream-4, nano-banana-pro both work)
- [x] Output appears in step card
- [x] Arranger correctly distinguishes "blend" vs "add to image" (fixed Dec 5)
- [x] Works with remove_background + composite workflow (4 images blended Dec 5)

### Editor Step ✅
- [x] Opens editor when clicked
- [x] Can draw foreground selection
- [x] Can draw multiple selections (Object 1, Object 2)
- [x] Selections persist when closing editor
- [x] Media source step ID correctly links to upload/style step
- [x] Selection masks saved correctly for next step

### Remove Background Step ✅
- [x] Uses cutout tool (not inpainting)
- [x] Keeps selected subject, removes background
- [x] Output has transparent background (PNG)
- [N/A] Works without editor step (auto-detection) - not a supported feature
- [x] Works with editor step (user selection)
- [x] Before/After preview shows original → cutout

### Remove Object Step ✅
- [x] Uses inpainting model (seededit-3.0 default)
- [x] Generates annotated image with labeled masks
- [x] Prompt references Object 1, Object 2, etc.
- [x] AI removes selected objects and fills background
- [x] Works for replacement (swap object for something else)
- [x] Before/After preview shows removal result

### Upscale Step ✅
- [x] Requires images from upload/style/generate
- [x] Uses correct tool (image.gen.upscale_batch)
- [x] Default model is philz1337x/clarity-upscaler
- [x] Provider/model pickers work
- [x] Before/After preview shows original → upscaled
- [x] Works with multiple images (batch) - images show after all complete
- [x] Credits deducted correctly (2 per image)

### Download Step ✅
- [x] Shows all final images from workflow
- [x] Download single image works
- [x] Click preview to download works (ZIP removed)
- [x] Correct images routed via export nodes

---

## Graph Execution (PlanV2)

### Compiler Cases
- [x] Case 0: generate + style (no upload) → separate T2I nodes *(tested Dec 5)*
- [x] Case 1: style + remove_background → both nodes present *(Scenario 8)*
- [x] Case 2: style only → scatter → T2I → gather *(Scenario 2)*
- [x] Case 3: remove_background only → scatter → cutout → gather *(Scenario 1)*
- [x] Case 4: generate + remove_background → T2I + cutout nodes *(tested Dec 5)*
- [x] Case 5: pure generate → single T2I node (no scatter) *(Scenario 4)*
- [x] Case 6: remove_object → T2I with annotated image *(Scenario 3)*
- [x] Case 7: blend → blend_images_batch *(tested Dec 5 with composite workflow)*
- [x] Case 8: upscale-only → scatter → upscale_batch → gather *(tested Dec 5)*
- [x] Case 9: generate + upscale → T2I → scatter → upscale_batch → gather *(just tested)*

### Export Nodes
- [x] Every tool node has corresponding export node
- [x] Export nodes have correct `to_step_id`
- [x] Artifacts route to correct UI steps
- [x] Download step receives final artifacts

### SSE Streaming
- [x] `plan_node_start` events update nodeStatusById
- [x] `plan_node_done` events mark success
- [ ] `run_error` events show error state
- [x] `plan_complete` signals workflow finished
- [ ] Reconnection works if stream disconnects

### Step → Node Mapping
- [x] stepNodeMap correctly links UI steps to graph nodes
- [x] Node status updates reflected in step card UI
- [x] Running spinner shows during execution
- [x] Success state shows after completion
- [ ] Error state shows on failure

---

## Credits & Billing ✅

### Credit Deduction
- [x] 2 credits per generated image
- [x] Credits checked before execution starts
- [x] Insufficient credits blocks execution with message
- [x] No double-charge on retry
- [x] Credits not deducted if generation fails

### Stripe Integration (Development Mode)
- [x] Checkout session creates correctly
- [x] $10 → 250 credits added on success
- [x] Webhook confirms payment
- [x] Credits visible in UI after purchase
- [x] Receipt/confirmation shown

---

## Error Handling ✅

### User-Facing Errors
- [x] Clear error message on API failure (materializer error propagation fixed Dec 5)
- [x] Retry button available after error
- [x] Timeout errors handled gracefully (30min workflows)
- [x] Rate limit errors (Replicate) shown to user
- [x] "Model doesn't support init_image" error shown (fixed Dec 5)

### System Errors
- [x] Graph execution failures logged
- [x] Partial failures don't lose completed work
- [x] Database errors don't crash worker
- [~] SSE reconnection on disconnect (not easily testable)

---

## UI/UX

### Workflow Builder ✅
- [x] AI intent input creates correct workflow
- [x] Steps editable after creation
- [ ] Steps reorderable (if supported)
- [x] Delete step works
- [x] Add step works
- [x] Changes persist after page reload

### Workflow Execution ✅
- [x] "Execute Workflow" runs all steps in order
- [x] Individual step buttons work correctly
- [x] Progress visible during execution
- [x] Results visible after completion

### Dark Mode
- [ ] All components readable in dark mode
- [ ] Icons visible
- [ ] Contrast sufficient

---

## Missing Features (Gap Analysis)

### NOT in Component Arranger (needs porting or decision)
- [x] **Upscale step** - ✅ ADDED & TESTED
- [ ] **Fill AI step** - exists in legacy planner only (consider if needed separately from remove_object)  

### Potential Additions
- [ ] Video step (future)
- [ ] Audio step (future)
- [ ] PDF step (future)

---

## Performance ✅

- [x] Workflow page loads < 2s
- [x] Image upload < 5s for normal sizes
- [x] Graph compilation < 1s
- [x] SSE connection established < 2s

---

## Security

- [x] API keys not exposed in frontend (verified - no keys in frontend code)
- [x] User can only access own workflows (owner_id checks in all routes)
- [x] File uploads validated (type + size)
- [x] SQL injection prevented (SQLAlchemy ORM + Pydantic validation)
- [x] XSS prevented (React default escaping)

---

## Sign-Off

| Area | Status | Tested By | Date |
|------|--------|-----------|------|
| Upload | ✅ Passed | User | Dec 5 |
| Generate | ✅ Passed | User | Dec 5 |
| Style | ✅ Passed | User | Dec 5 |
| Blend | ✅ Passed | User | Dec 5 |
| Editor | ✅ Passed | User | Dec 5 |
| Remove BG | ✅ Passed | User | Dec 5 |
| Remove Object | ✅ Passed | User | Dec 5 |
| Upscale | ✅ Passed | User | Dec 5 |
| Download | ✅ Passed | User | Dec 5 |
| Credits | ✅ Passed | User | Dec 5 |
| Error Handling | ✅ Passed | User | Dec 5 |
| Performance | ✅ Passed | User | Dec 5 |
| Security | ✅ Passed | Code Review | Dec 5 |
