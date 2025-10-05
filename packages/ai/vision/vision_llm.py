"""
Vision LLM adapter for selecting target masks based on an exemplar overlay and user request.
Uses OpenRouter vision-capable models via pydantic_ai.
"""
from __future__ import annotations

import os
import json
import re
from typing import List, Dict, Any, Optional
from pathlib import Path

from pydantic_ai import Agent, BinaryContent
from pydantic_ai.models.openai import OpenAIModel
from pydantic_ai.providers.openai import OpenAIProvider
from shared.deps.model_config import resolve_model
import logging
logger = logging.getLogger(__name__)
import asyncio

# Ensure environment variables are loaded in worker context as well
try:
    from dotenv import load_dotenv  # type: ignore
    load_dotenv()
except Exception:
    # If dotenv isn't available, proceed; env may already be set by container
    pass

# System prompt enforces JSON-only output and the selection task
MASK_SELECTION_SYSTEM_PROMPT = (
    "You are a vision assistant that selects which labeled masks in target overlay images "
    "correspond to the SAME object/region as highlighted in an exemplar overlay.\n\n"
    "Rules:\n"
    "- The FIRST image you receive is the EXEMPLAR OVERLAY (single selection area).\n"
    "- Subsequent images are TARGET OVERLAYS. Each target has colored regions labeled M1, M2, ...\n"
    "- For EACH target overlay, identify masks that match the exemplar selection.\n"
    "- HINT: The color of a label's border always matches the color of the contour of the mask it belongs to.\n"
    "- IMPORTANT: Distinguish between multi-part subjects vs multiple subjects:\n"
    "  * If ONE subject is split across multiple masks (e.g., person's head=M1, body=M5), "
    "return as SINGLE STRING: \"M1_M5\" (underscore-separated, will be merged)\n"
    "  * If MULTIPLE separate subjects match (e.g., two different people), "
    "return as LIST: [\"M2\", \"M8\"] (each is a complete subject)\n"
    "- If none match well, return an empty list for that target.\n"
    "- Be conservative: prefer precision over recall.\n\n"
    "IMPORTANT OUTPUT FORMAT:\n"
    "Return STRICT JSON with no commentary, no code fences, exactly:\n"
    "{\n"
    "  \"selections\": [\n"
    "    { \"mediaId\": \"<id>\", \"mask_ids\": [\"M1_M5\"] },  // One subject split across M1 and M5\n"
    "    { \"mediaId\": \"<id>\", \"mask_ids\": [\"M2\", \"M8\"] },  // Two separate subjects\n"
    "    ...\n"
    "  ]\n"
    "}\n"
)

# Default timeout (seconds) for the LLM call to avoid long hangs with robust parsing
_LLM_TIMEOUT_ENV = (os.getenv("LLM_TIMEOUT_SEC", "") or "").strip()
try:
    DEFAULT_LLM_TIMEOUT_SEC = int(_LLM_TIMEOUT_ENV) if _LLM_TIMEOUT_ENV else 30
except ValueError:
    DEFAULT_LLM_TIMEOUT_SEC = 30


def get_mask_selection_agent(model_name: Optional[str] = None) -> Agent:
    """Configure a vision-capable agent via OpenRouter using centralized model config."""
    model_resolved = resolve_model("vision", model_name)
    vision_model = OpenAIModel(
        model_resolved,
        provider=OpenAIProvider(
            base_url="https://openrouter.ai/api/v1",
            api_key=os.getenv("OPENROUTER_API_KEY"),
        ),
    )
    # Instrumentation for debugging in worker logs
    print("[vision_llm] get_agent", {
        "model": model_resolved,
        "api_key_present": bool(os.getenv("OPENROUTER_API_KEY")),
    }, flush=True)
    return Agent(model=vision_model, output_type=str, system_prompt=MASK_SELECTION_SYSTEM_PROMPT, retries=1)


async def select_masks_based_on_exemplar(
    exemplar_overlay_abs_path: str,
    targets: List[Dict[str, str]],
    user_request: Optional[str] = None,
    batch_size: int = 5,
) -> Dict[str, Any]:
    """
    Call vision LLM to select matching masks in targets based on exemplar.
    For large numbers of targets, processes them in batches to avoid context limits.

    Args:
        exemplar_overlay_abs_path: Absolute path to the exemplar overlay image
        targets: List of dicts with mediaId and overlay_abs_path for each target
        user_request: Optional user context/request
        batch_size: Maximum number of targets to process in a single LLM call

    Returns:
        Dict with "selections" key containing list of {"mediaId": ..., "mask_ids": [...]}
    """
    # If the OpenRouter API key is missing, skip LLM and return empty selections gracefully
    if not os.getenv("OPENROUTER_API_KEY"):
        logger.warning("OPENROUTER_API_KEY not set; skipping LLM selection and returning empty selections.")
        print("[vision_llm] missing_api_key_skip", {"targets": len(targets)}, flush=True)
        return {"selections": [], "_error": "OPENROUTER_API_KEY not set"}

    print("[vision_llm] start", {
        "user_request_len": len(user_request or ""),
        "exemplar_overlay": exemplar_overlay_abs_path,
        "targets": len(targets),
        "batch_size": batch_size,
        "timeout_sec": DEFAULT_LLM_TIMEOUT_SEC,
    }, flush=True)

    # Prepare binary contents helper
    def _media_type_from_path(p: str) -> str:
        ext = Path(p).suffix.lower()
        if ext in [".jpg", ".jpeg"]:
            return "image/jpeg"
        if ext == ".png":
            return "image/png"
        if ext == ".webp":
            return "image/webp"
        return "image/*"

    # Compress large images to reduce token usage
    def _compress_image_if_needed(image_bytes: bytes, threshold_mb: float = 1.0, quality: int = 60) -> bytes:
        """
        Compress image if it's larger than threshold_mb to reduce token usage.
        
        Args:
            image_bytes: Original image bytes
            threshold_mb: Size threshold in MB (default 1.0 MB)
            quality: JPEG quality for compression (default 60%)
            
        Returns:
            Compressed image bytes or original if below threshold
        """
        size_mb = len(image_bytes) / (1024 * 1024)
        
        if size_mb < threshold_mb:
            return image_bytes
        
        try:
            from PIL import Image
            import io
            
            # Load image
            img = Image.open(io.BytesIO(image_bytes))
            
            # Convert RGBA to RGB if needed (for JPEG compatibility)
            if img.mode == 'RGBA':
                # Create white background
                background = Image.new('RGB', img.size, (255, 255, 255))
                background.paste(img, mask=img.split()[3])  # Use alpha channel as mask
                img = background
            elif img.mode not in ('RGB', 'L'):
                img = img.convert('RGB')
            
            # Compress to JPEG with specified quality
            output = io.BytesIO()
            img.save(output, format='JPEG', quality=quality, optimize=True)
            compressed_bytes = output.getvalue()
            
            compressed_size_mb = len(compressed_bytes) / (1024 * 1024)
            reduction_pct = ((size_mb - compressed_size_mb) / size_mb) * 100
            
            print("[vision_llm] image_compressed", {
                "original_mb": round(size_mb, 2),
                "compressed_mb": round(compressed_size_mb, 2),
                "reduction_pct": round(reduction_pct, 1),
                "quality": quality
            }, flush=True)
            
            return compressed_bytes
        except Exception as e:
            print("[vision_llm] compression_failed", {"error": str(e)}, flush=True)
            return image_bytes

    # Read exemplar once (will be reused for all batches)
    ex_bytes_raw = Path(exemplar_overlay_abs_path).read_bytes()
    ex_bytes = _compress_image_if_needed(ex_bytes_raw)
    ex_media_type = _media_type_from_path(exemplar_overlay_abs_path) if len(ex_bytes) == len(ex_bytes_raw) else "image/jpeg"
    print("[vision_llm] exemplar_read", {"bytes": len(ex_bytes), "media_type": ex_media_type}, flush=True)

    # Process targets in batches to avoid context limits
    all_selections: List[Dict[str, Any]] = []
    errors: List[str] = []

    # Fallback parser: handle non-JSON responses like "For Image 2, keep `M5`." lines
    def _fallback_parse_to_json(text: str, batch_targets: List[Dict[str, str]]) -> Optional[Dict[str, Any]]:
        # Try to rescue embedded JSON first
        try:
            m = re.search(r"\{[\s\S]*\}", text)
            if m:
                sub = m.group(0)
                sub = sub.replace("`", "")
                sub = sub.replace("'", '"')
                data = json.loads(sub)
                if isinstance(data, dict) and "selections" in data:
                    return data
        except Exception:
            pass

        # Parse informal instructions per line
        selections: List[Dict[str, Any]] = []
        for line in text.splitlines():
            m = re.search(r"Image\s+(\d+)", line, flags=re.IGNORECASE)
            if not m:
                continue
            try:
                img_num = int(m.group(1))
            except Exception:
                continue
            # Image indexing: 1=exemplar, so Image 2 corresponds to first target in this batch
            idx = img_num - 2
            if idx < 0 or idx >= len(batch_targets):
                continue
            media_id = batch_targets[idx].get("mediaId")
            if not media_id:
                continue

            # Prefer backticked tokens e.g., `M5` or `M1_M5`
            tokens = re.findall(r"`([^`]+)`", line)
            mask_ids: List[str] = []
            if tokens:
                for tok in tokens:
                    tok = tok.strip()
                    if tok:
                        mask_ids.append(tok)
            else:
                # Attempt to parse list form: ["M2", "M8"]
                mlist = re.search(r"\[([^\]]+)\]", line)
                if mlist:
                    items = [i.strip().strip('"').strip("'") for i in mlist.group(1).split(',') if i.strip()]
                    mask_ids.extend([it for it in items if it])
                else:
                    # Last resort: extract patterns like M1 or M1_M5 as a single token
                    mask_ids.extend(re.findall(r"\bM\d+(?:_M?\d+)*\b", line))

            if media_id and mask_ids:
                selections.append({"mediaId": media_id, "mask_ids": mask_ids})

        if selections:
            return {"selections": selections}
        return None

    for batch_start in range(0, len(targets), batch_size):
        batch_end = min(batch_start + batch_size, len(targets))
        batch_targets = targets[batch_start:batch_end]
        batch_num = (batch_start // batch_size) + 1
        total_batches = (len(targets) + batch_size - 1) // batch_size

        print(f"[vision_llm] processing_batch", {
            "batch": batch_num,
            "total_batches": total_batches,
            "batch_size": len(batch_targets),
            "batch_start": batch_start,
            "batch_end": batch_end
        }, flush=True)

        # Read batch targets and compress if needed
        target_bytes: List[bytes] = []
        target_media_types: List[str] = []
        for t in batch_targets:
            p = t["overlay_abs_path"]
            raw_bytes = Path(p).read_bytes()
            compressed_bytes = _compress_image_if_needed(raw_bytes)
            target_bytes.append(compressed_bytes)
            # Use JPEG media type if compressed, otherwise use original
            target_media_types.append("image/jpeg" if len(compressed_bytes) != len(raw_bytes) else _media_type_from_path(p))
        total_target_bytes = sum(len(b) for b in target_bytes)
        print("[vision_llm] batch_targets_read", {"count": len(target_bytes), "total_bytes": total_target_bytes}, flush=True)

        # Build textual prompt for this batch
        num_batch_targets = len(batch_targets)
        lines = [
            f"I just uploaded {num_batch_targets + 1} images with mask overlays on them.",
            "The first image is the exemplar image which shows you which mask we want to keep in the target images.",
            f"Images 2 through {num_batch_targets + 1} are the target images.",
            "There are multiple mask overlays in the target images with labels on them (like M1, M2, M3, etc).",
            "I want you to tell me which labels we should keep based on the exemplar image.",
            "NOTE: What to keep on the target images could be represented by more than one mask overlay.",
            "",
            f"User request/context: {user_request}" if user_request else "",
            "",
            "Target images (in order after the exemplar):",
        ]
        for idx, t in enumerate(batch_targets, start=1):
            lines.append(f"  Image {idx + 1}: mediaId={t['mediaId']}")
        user_prompt = "\n".join(lines)

        # Compose inputs: prompt, exemplar first, then batch targets
        inputs: List[Any] = [user_prompt, BinaryContent(data=ex_bytes, media_type=ex_media_type)]
        for b, mt in zip(target_bytes, target_media_types):
            inputs.append(BinaryContent(data=b, media_type=mt))

        # Run agent for this batch
        agent = get_mask_selection_agent()  # Create fresh agent for each batch
        try:
            print("[vision_llm] calling_agent_batch", {"batch": batch_num, "inputs": len(inputs)}, flush=True)
            # Enforce a timeout to avoid hanging batches
            result = await asyncio.wait_for(agent.run(inputs), timeout=DEFAULT_LLM_TIMEOUT_SEC)
            output = result.output
            preview = (output[:200] + "...") if isinstance(output, str) and len(output) > 200 else output
            print("[vision_llm] batch_response", {"batch": batch_num, "len": len(output) if isinstance(output, str) else None, "preview": preview}, flush=True)

            # Clean possible code fences and stray backticks
            clean = re.sub(r"```json|```", "", output).strip()
            clean = clean.replace("`", "")

            # Parse JSON for this batch, with a robust fallback for informal text
            try:
                data = json.loads(clean)
            except Exception:
                fallback = _fallback_parse_to_json(output, batch_targets)
                if fallback:
                    data = fallback
                    print("[vision_llm] batch_parse_fallback_ok", {"batch": batch_num, "selections": len(data.get("selections", []))}, flush=True)
                else:
                    raise
            # Basic validation
            if not isinstance(data, dict) or "selections" not in data:
                raise ValueError("Missing 'selections' field in LLM output")
            if not isinstance(data["selections"], list):
                raise ValueError("'selections' must be a list")

            # Add batch selections to overall results
            batch_selections = data.get("selections", [])
            all_selections.extend(batch_selections)
            print("[vision_llm] batch_parse_ok", {"batch": batch_num, "selections": len(batch_selections)}, flush=True)

        except asyncio.TimeoutError:
            error_msg = f"Batch {batch_num} timed out after {DEFAULT_LLM_TIMEOUT_SEC}s"
            logger.error(error_msg)
            print("[vision_llm] batch_timeout", {"batch": batch_num, "timeout_sec": DEFAULT_LLM_TIMEOUT_SEC}, flush=True)
            errors.append(error_msg)
            # Continue with next batch

        except Exception as e:
            error_msg = f"Batch {batch_num} failed: {str(e)}"
            logger.exception(f"Vision LLM batch {batch_num} failed")
            print("[vision_llm] batch_exception", {"batch": batch_num, "error": str(e)}, flush=True)
            errors.append(error_msg)
            # Continue with next batch

    # Return aggregated results
    result: Dict[str, Any] = {"selections": all_selections}
    if errors:
        result["_batch_errors"] = errors
        print("[vision_llm] batch_processing_complete_with_errors", {"total_selections": len(all_selections), "errors": len(errors)}, flush=True)
    else:
        print("[vision_llm] batch_processing_complete", {"total_selections": len(all_selections)}, flush=True)

    return result
