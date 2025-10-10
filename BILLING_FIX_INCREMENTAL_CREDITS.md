# Billing Fix: Incremental Credits & Permanent Upload Limit Removal

## Issues Fixed

### 1. **Credits Were Being RESET Instead of INCREMENTED**
**Problem:** When a user purchased 500 credits, the system was setting their total to exactly 500, not adding to existing credits.

**Impact:** If a user had 200 credits and bought 500 more, they'd end up with 500 instead of 700.

### 2. **Upload Limits Were Being "Reset to 0" Not Removed**
**Problem:** The system was resetting upload counters to 0, implying limits would apply again.

**Impact:** Paying customers should have NO upload limits ever, not just reset counters.

---

## Solution Implemented

### Backend Changes

#### 1. **New Function: `add_credits()` in `/apps/api/app/redis_client.py`**
```python
def add_credits(sub: str, amount: int) -> Tuple[int, int]:
    """Add credits to a user's account (increment, not replace)."""
    credits_key, _ = user_keys(sub)
    current_credits, uploads = get_counters(sub)
    new_credits = max(current_credits + amount, 0)
    _set(credits_key, str(new_credits))
    return get_counters(sub)
```

**What it does:**
- Gets current credits
- Adds the new amount
- Sets the incremented total
- Returns new totals

#### 2. **New Endpoint: `/v1/admin/add-credits` in `/apps/api/app/routers/admin.py`**
```python
@router.post("/add-credits")
def admin_add_credits(payload: AddCreditsRequest, x_admin_secret: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """Add credits to a user's account (incremental). For paying customers after purchase."""
    _require_admin(x_admin_secret)
    
    if payload.credits <= 0:
        raise HTTPException(status_code=400, detail="Credits must be positive")
    
    credits, uploads = add_credits(payload.sub, payload.credits)
    return {
        "sub": payload.sub,
        "credits": credits,
        "uploads": uploads,
        "added": payload.credits,
    }
```

**Request:**
```json
{
  "sub": "user-id-here",
  "credits": 500
}
```

**Response:**
```json
{
  "sub": "user-id-here",
  "credits": 1200,    // New total
  "uploads": 5,        // Current uploads used
  "added": 500         // Amount just added
}
```

### Frontend Changes

#### 3. **Updated `/api/billing/confirm/route.ts`**

**Before:**
```typescript
// Reset credits to 500 (wrong!)
body: JSON.stringify({ sub, credits: 500, uploads: 0 })
```

**After:**
```typescript
// Update user to 'pro' plan with paying customer flag
body: JSON.stringify({ data: { plan: 'pro', is_paying_customer: true } })

// Add 500 credits incrementally
const grant = await fetch(`${API_BASE}/v1/admin/add-credits`, {
  method: 'POST',
  body: JSON.stringify({ sub, credits: 500 }),
  ...
})
```

**Benefits:**
- ✅ Credits are added, not reset
- ✅ User is marked as paying customer
- ✅ Plan changed to "pro" (removes upload limits)
- ✅ Returns new credit total

#### 4. **Updated Success Page** `/app/billing/success/page.tsx`

**Now shows:**
- ✓ Credits added (500)
- ✓ New total (e.g., 1,200 credits)
- ✓ "Upload limits removed permanently" (not just "reset")

---

## How Upload Limits Work Now

### Upload Limit Logic (`/apps/api/app/routers/uploads.py`)
```python
# Enforce upload limit for free/anonymous plans ONLY
if normalized_plan in {"free", "anon", "anonymous"}:
    credits, uploads_used = ensure_defaults(sub, plan=normalized_plan)
    if uploads_used >= FREE_PLAN_UPLOAD_LIMIT:
        raise HTTPException(status_code=403, detail="Upload limit exceeded")
```

### Plan Types
- **`"free"` / `"anon"` / `"anonymous"`** → 15 upload limit
- **`"pro"`** → NO upload limit (bypass the check entirely)

### After Payment
1. User's plan is set to `"pro"` in Supabase user_metadata
2. User's `is_paying_customer` flag is set to `true`
3. All future requests see plan = "pro"
4. Upload limit check is skipped (not in the list above)

---

## Testing Scenarios

### Scenario 1: Fresh User Buys Credits
```
Initial: 500 free credits, 0 uploads
Purchase: 500 credits
Result: 1000 credits, pro plan, no upload limits
```

### Scenario 2: User With Existing Credits Buys More
```
Initial: 200 credits, 10 uploads, free plan
Purchase: 500 credits
Result: 700 credits, pro plan, no upload limits
```

### Scenario 3: Pro User Buys More Credits
```
Initial: 50 credits, 100 uploads, pro plan
Purchase: 500 credits
Result: 550 credits, pro plan, no upload limits
```

### Scenario 4: User Consumes Credits, Then Buys
```
Initial: 0 credits, 15 uploads, free plan
Purchase: 500 credits
Result: 500 credits, pro plan, no upload limits
```

---

## Testing the Fix

### Test Payment Flow
1. Sign in to the app
2. Check current credits (e.g., 200)
3. Click "Buy Credits" on dashboard
4. Complete Stripe checkout with test card:
   - Card: `4242 4242 4242 4242`
   - Expiry: `12/25`
   - CVC: `123`
5. Success page should show:
   - "500 credits added"
   - "New total: 700 credits"
   - "Upload limits removed permanently"
6. Dashboard should show updated credits
7. Try uploading 20+ images (should work with no limits)

### Verify Backend
```bash
# Check admin endpoint
curl -X POST http://localhost:8000/v1/admin/add-credits \
  -H "x-admin-secret: YOUR_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"sub":"test-user-id","credits":500}'

# Response should show new total
{
  "sub": "test-user-id",
  "credits": 1200,
  "uploads": 5,
  "added": 500
}
```

---

## Database State

### Supabase User Metadata (After Payment)
```json
{
  "plan": "pro",
  "is_paying_customer": true
}
```

### Redis Keys (After Payment)
```
credits:{user_id} → "1200"  // Incremented, not reset
uploads:{user_id} → "5"      // Counter continues (but not enforced for pro)
```

---

## Migration Notes

### Existing Pro Users
No migration needed. The new system will:
- Continue to bypass upload limits (plan="pro")
- Add credits incrementally on next purchase

### Existing Free Users Who Already Paid (if any)
If you have users who paid but were incorrectly kept on "free" plan:
1. Manually update their Supabase user_metadata:
   ```sql
   UPDATE auth.users
   SET raw_user_meta_data = raw_user_meta_data || '{"plan":"pro","is_paying_customer":true}'::jsonb
   WHERE id IN (SELECT DISTINCT user_id FROM payments WHERE status='completed');
   ```

---

## Security Considerations

### ✅ What's Secure
- Admin endpoint requires `x-admin-secret` header
- Credits can only be added via server-side secret
- No client-side credit manipulation possible
- Stripe session verification before granting credits

### ⚠️ Important
- Never expose `ADMIN_API_SECRET` to frontend
- Always verify Stripe payment status before calling `/add-credits`
- Log all credit additions for audit trail

---

## API Reference

### New Endpoint: POST `/v1/admin/add-credits`

**Headers:**
```
x-admin-secret: YOUR_ADMIN_SECRET
Content-Type: application/json
```

**Request Body:**
```json
{
  "sub": "string (required)",
  "credits": "integer (required, positive)"
}
```

**Response (200 OK):**
```json
{
  "sub": "user-id",
  "credits": 1200,     // New total
  "uploads": 10,       // Current uploads
  "added": 500         // Amount just added
}
```

**Errors:**
- `400` - Invalid credits (must be positive)
- `403` - Missing or invalid admin secret

---

## Rollback Plan

If issues arise, you can revert to old behavior:

### Backend Rollback
```python
# In /apps/api/app/routers/admin.py
# Change endpoint back to /reset-counters with:
body: JSON.stringify({ sub, credits: 500, uploads: 0 })
```

### Frontend Rollback
```typescript
// In billing/confirm/route.ts
const grant = await fetch(`${API_BASE}/v1/admin/reset-counters`, {
  body: JSON.stringify({ sub, credits: 500, uploads: 0 }),
})
```

---

## Files Modified

### Backend
- ✅ `/apps/api/app/redis_client.py` - Added `add_credits()` function
- ✅ `/apps/api/app/routers/admin.py` - Added `/add-credits` endpoint

### Frontend
- ✅ `/src/app/api/billing/confirm/route.ts` - Changed to use `/add-credits`
- ✅ `/src/app/billing/success/page.tsx` - Updated UI to show total

### No Changes Needed
- ❌ Upload limit logic (already works correctly)
- ❌ Plan checking (already works correctly)

---

## Summary

### Before ❌
- Credits were RESET to 500 (lost existing credits)
- Upload counters reset to 0 (limits still applied)
- No distinction between free and paying customers

### After ✅
- Credits are ADDED/INCREMENTED (500 + existing)
- Plan changed to "pro" (upload limits permanently removed)
- Paying customers clearly marked with `is_paying_customer: true`
- Success page shows new total credits

### Benefits
- 🎯 Correct accounting (users keep their credits)
- 💰 Better for business (users can accumulate credits)
- 🚀 Better UX (no upload limits for paying customers)
- 📊 Clear audit trail (track additions vs resets)

---

## Next Steps (Optional)

1. **Add Audit Logging**
   - Log all credit additions to database
   - Track purchase history per user

2. **Show Purchase History**
   - Display past purchases on dashboard
   - Show dates, amounts, credits added

3. **Stripe Webhooks** (More Reliable)
   - Handle `checkout.session.completed` event
   - Redundant credit granting protection
   - Handle refunds/chargebacks

4. **Different Credit Packages**
   - 100 credits - $2
   - 500 credits - $10
   - 1000 credits - $18 (10% discount)
