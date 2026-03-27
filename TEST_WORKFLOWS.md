# Real-World Workflow Test Scenarios

Use these scenarios to test the workflow creation, editing, and execution functionality.

---

## 1. Product Photography - Background Removal

**Request to type:**
```
I want to upload product photos and remove the backgrounds to create transparent cutouts for my e-commerce website
```

**Expected workflow:**
1. Upload Images
2. Make Selection (Editor) - select the product
3. Remove Background (AI)
4. Download

**Test steps:**
- [ ] Upload 2-3 product photos
- [ ] Open editor and draw selection around each product
- [ ] Execute "Remove Background" step
- [ ] Verify transparent PNG outputs
- [ ] Download results

---

## 2. Social Media Content - Style Transfer

**Request to type:**
```
Upload my photos and apply anime/illustration style to them for social media posts
```

**Expected workflow:**
1. Upload Images
2. Apply Styles (AI) - with prompt like "anime style illustration"
3. Download

**Test steps:**
- [ ] Upload 2 casual photos
- [ ] Enter prompt: "anime style illustration, vibrant colors"
- [ ] Select model: bytedance/seedream-4
- [ ] Execute "Apply Styles" step
- [ ] Verify stylized outputs

---

## 3. Object Removal - Photo Editing

**Request to type:**
```
I need to upload photos and remove unwanted objects like photobombers or trash
```

**Expected workflow:**
1. Upload Images
2. Make Selection (Editor) - mark objects to remove
3. Remove Object (AI)
4. Download

**Test steps:**
- [ ] Upload photos with unwanted objects
- [ ] Open editor and mark objects with "Object 1", "Object 2" labels
- [ ] Enter prompt: "remove Object 1, fill with natural background"
- [ ] Execute "Remove Object" step
- [ ] Verify objects are removed and area is filled naturally

---

## 4. Pure Text-to-Image Generation

**Request to type:**
```
Generate 3 images of a futuristic city with flying cars at sunset
```

**Expected workflow:**
1. Generate Images (AI) - NO upload step
2. Download

**Test steps:**
- [ ] Verify NO upload step is created
- [ ] Enter prompt variations (one per line):
  ```
  futuristic city with flying cars at golden hour sunset
  cyberpunk metropolis with hovering vehicles at dusk
  sci-fi urban skyline with air traffic at twilight
  ```
- [ ] Execute "Generate Images"
- [ ] Verify 3 different images are generated

---

## 5. Multi-Step: Generate + Edit

**Request to type:**
```
Generate an image of a cat on a couch, then I want to add a hat to the cat
```

**Expected workflow:**
1. Generate Images (AI)
2. Make Selection (Editor) - for the area where hat should go
3. Apply Styles (AI) or Fill (AI) - to add the hat
4. Download

**Test steps:**
- [ ] Generate the cat image first
- [ ] Open editor on generated output
- [ ] Mark the cat's head area
- [ ] Use inpainting with prompt: "add a cute party hat on the cat"
- [ ] Verify the hat is added

---

## 6. Batch Processing - Multiple Uploads

**Request to type:**
```
Process my batch of photos - remove backgrounds from all of them
```

**Test steps:**
- [ ] Upload 4-5 images at once
- [ ] Delete one image (test deletion)
- [ ] Verify deleted image doesn't reappear after refresh
- [ ] Add another image (test addition)
- [ ] Process remaining images

---

## 7. Manual Step Addition/Deletion Test

**Purpose:** Test the step persistence feature

**Test steps:**
- [ ] Create any workflow
- [ ] Manually add "Remove Object (AI)" step via the + button
- [ ] Manually add "Editor" step
- [ ] Delete one step
- [ ] Navigate away to dashboard
- [ ] Re-open the workflow
- [ ] Verify added steps are still there
- [ ] Verify deleted step is gone

---

## 8. Style + Object Removal Combo

**Request to type:**
```
Upload my photos, apply a vintage film style, then remove any text or logos
```

**Expected workflow:**
1. Upload Images
2. Apply Styles (AI) - vintage film look
3. Make Selection (Editor) - mark text/logos
4. Remove Object (AI)
5. Download

**Test steps:**
- [ ] Upload photos with text/watermarks
- [ ] Apply vintage style first
- [ ] On styled output, mark text areas
- [ ] Remove the marked objects
- [ ] Verify clean vintage-styled output

---

## Quick Functional Tests

### Upload Step Tests
- [ ] Upload single file
- [ ] Upload multiple files
- [ ] Delete uploaded file - verify it's gone
- [ ] Delete then re-upload - verify works
- [ ] Close and reopen workflow - verify uploads persist

### Step Management Tests  
- [ ] Add step manually
- [ ] Delete step manually
- [ ] Reorder steps (if available)
- [ ] Close and reopen - verify changes persist

### Execution Tests
- [ ] Execute single step
- [ ] Execute full workflow
- [ ] Cancel mid-execution
- [ ] Handle errors gracefully

---

## Notes

- **Default Models:**
  - Text-to-image: `bytedance/seedream-4`
  - Inpainting/Editing: `bytedance/seededit-3.0`
  - Provider: Replicate

- **Key Features to Verify:**
  - Step persistence (add/delete/reorder)
  - Media persistence (upload/delete)
  - Selection persistence (masks/annotations)
  - Graph compilation correctness
  - Artifact routing to correct steps
