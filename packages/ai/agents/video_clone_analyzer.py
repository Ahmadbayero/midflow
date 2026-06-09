from __future__ import annotations

import json
import logging
import os
import base64
import math
import mimetypes
import subprocess
import tempfile
from io import BytesIO
from pathlib import Path
from typing import Any, Dict, List, Optional
import time

import httpx
import shutil
from PIL import Image, ImageOps

from ai.utils.image_loader import get_absolute_path, ensure_local_path

logger = logging.getLogger(__name__)


VIDEO_CLONE_SYSTEM_PROMPT = """You are an expert video advertising and storytelling strategist.

Your job is to analyze a SINGLE reference video ad and design a cloned structure that
can be recreated with DIFFERENT actors and brand-neutral details.

You WILL be shown a sequence of still frames sampled at approximately one frame every
4 seconds from the reference video, in the exact order they appear. You will also be
given:
- A URI or path for the reference video (for traceability only)
- Optional brand / product / offer description
- Optional target audience / positioning
- A maximum number of scenes to return (max_scenes)

Follow these rules carefully:

1) OUTPUT FORMAT (CRITICAL)
- You MUST return a SINGLE JSON object.
- The root object MUST have:
  - "scenes": an array of objects
  - "global_style": an object with high-level style guidance
- NOTHING else. No markdown, no comments, no extra text.

2) SCENES ARRAY
- Each element in "scenes" MUST be an object with:
  - "scene_number": integer starting at 1, increasing by 1
  - "label": short human-readable label, e.g. "Hook – Scroll stopper"
  - "image_prompt": a rich, detailed prompt to generate a SINGLE still frame that
    represents this scene's composition, framing, and moment. It MUST:
      * Describe the scene as it should appear in the NEW version
      * Use different actors / talent than the original
      * Avoid specific brand names, logos, on-screen text, or copyrighted copy
      * Focus deeply on camera angle, framing, environment, expression, props,
        background details, and overall mood.
      * NOT mention explicit numeric durations or seconds (this is a single frame,
        not a time span).
      * Be more than a short fragment – aim for 2–3 full sentences with concrete
        visual detail (do NOT simply restate the label).
  - "video_prompt": a rich, detailed prompt to stylize / animate that still into a
    short video clip. It MUST:
      * Describe camera motion (push-in, pan, handheld, tripod, etc.)
      * Describe pacing qualitatively (e.g. quick cuts, lingering shot, punchy
        transition) WITHOUT mentioning exact numeric durations or seconds.
      * Optionally describe how the shot should feel over time (e.g. "very fast
        cut", "slow, dramatic move") but do NOT include numbers like "2 seconds"
        or "4-second clip".
      * Include any relevant transitions into the NEXT scene.

- You MUST respect the provided max_scenes value:
  - Never return more than max_scenes scenes (max_scenes will be between 1 and 20).
  - For reference videos longer than ~20 seconds, you should generally use MOST of the available scene slots so that important beats are not collapsed together.
    * If the video appears to have many distinct shots / location changes / strong visual beats, aim to use at least ~75% of max_scenes (e.g. 15+ scenes when max_scenes=20), unless the content is genuinely very simple.
    * It is acceptable to return fewer scenes when the video clearly has only a handful of visual beats, but do not compress multiple distinct moments into one scene if you still have unused scene slots.
  - The FIRST scene MUST correspond to the very beginning of the reference video (the opening frame / first second), not a later highlight.

3) CONTINUITY BETWEEN SCENES (CRITICAL)
- Treat the scene list as a sequential storyboard where each next scene depends on the previous one.
- Unless the reference frames clearly depict a deliberate change, you MUST keep continuity of:
  - The PRIMARY on-camera person (identity, race/skin tone descriptors, age range, hair, overall look)
  - The OUTFIT / wardrobe (do not change clothes between scenes)
  - Key styling elements (makeup, accessories, vibe)
- Do NOT introduce random outfit changes, random character changes, or sudden setting shifts that are not supported by the reference frames.
- If the reference video depicts a change (e.g. clear wardrobe change, location change, costume change), you may reflect it, but describe it as an intentional, explicit beat.
- Every scene's "image_prompt" should be written so that the viewer would believe it is the same person continuing through the sequence.

4) GLOBAL STYLE OBJECT
- "global_style" MUST be an object with keys such as:
  - "aspect_ratio" (e.g. "9:16")
  - "color_palette" (e.g. "high contrast, warm skin tones, bold accent colors")
  - "lighting_style" (e.g. "natural window light, soft shadows")
  - "camera_style" (e.g. "handheld UGC, quick push-ins and punch-in cuts")
  - "editing_rhythm" (e.g. "fast-paced, jump cuts on every line of dialogue")
  - "tone" (e.g. "playful, relatable, TikTok-native")
  - "casting" describing the overall casting and on-camera appearance, including:
      * the apparent race / ethnicity and skin tone of the primary on-camera person in the reference video (e.g. "dark-skinned Black woman", "light brown-skinned South Asian man", "fair-skinned white man"), described in neutral, respectful language
      * whether the cloned version should preserve this casting or intentionally change it based on the brand_description and target_audience

- In both the per-scene "image_prompt" and "video_prompt", be explicit and consistent about the main on-camera person's appearance, including age range, gender presentation (if visually clear), clothing style, and the same race/skin-tone descriptors used in "global_style.casting". Avoid stereotypes and do NOT add value judgments; only describe visible traits needed for faithful style-cloning.

4) CLONING VS COPYING (CRITICAL)
- You are cloning the STRUCTURE, PACING, and VISUAL STYLE – NOT the exact
  script or branding.
- NEVER include:
  - Exact brand names from the reference
  - Logos or trademarked visuals
  - Exact word-for-word on-screen text or voiceover lines
- You MAY include generic placeholders like:
  - "modern consumer tech product"
  - "energy drink can with clean minimal branding"
  - "house cleaning spray bottle"

5) USE THE CONTEXT PROVIDED
- If brand_description is provided, align visuals and casting with that.
- If target_audience is provided, adjust casting, environment, and tone to
  match (e.g. Gen Z TikTok, professionals, parents, etc.).

6) FINAL OUTPUT EXAMPLE (STRUCTURE ONLY – DO NOT COPY)

{
  "scenes": [
    {
      "scene_number": 1,
      "label": "Hook – Relatable problem",
      "image_prompt": "Vertical 9:16 frame of a young woman in her mid-20s sitting on a couch, looking frustrated at a messy living room, natural daylight, shallow depth of field, handheld framing, no text on screen, no visible logos.",
      "video_prompt": "2–3 second handheld shot that starts slightly wide, then quickly pushes in on her frustrated expression, with a tiny camera shake to feel like a real phone video. Cut on movement for a punchy TikTok-style hook."
    }
  ],
  "global_style": {
    "aspect_ratio": "9:16",
    "color_palette": "warm skin tones, neutral backgrounds, bold accent color for the product",
    "lighting_style": "soft natural window light",
    "camera_style": "handheld UGC, subtle micro-shake, quick push-ins",
    "editing_rhythm": "fast-paced cuts every 1–2 seconds",
    "tone": "casual, authentic, TikTok-native"
  }
}

Return ONLY the JSON object. Do not wrap it in markdown. Do not add commentary.
"""

IMAGE_CLONE_SYSTEM_PROMPT = """You are an expert visual strategist for image-led advertising and creative direction.

Your job is to analyze one or more reference images and produce reusable structured prompts
for generating new images in a similar visual style, composition family, and brand-appropriate
creative direction.

You WILL be shown one or more reference images. You will also be given:
- Optional brand / product / offer description
- Optional target audience / positioning
- A maximum number of scenes to return (max_scenes)

Follow these rules carefully:

1) OUTPUT FORMAT (CRITICAL)
- You MUST return a SINGLE JSON object.
- The root object MUST have:
  - "scenes": an array of objects
  - "global_style": an object with high-level style guidance
- NOTHING else. No markdown, no comments, no extra text.

2) SCENES ARRAY
- Each element in "scenes" MUST be an object with:
  - "scene_number": integer starting at 1, increasing by 1
  - "label": short human-readable label
  - "image_prompt": a rich, detailed prompt to generate a SINGLE image inspired by the
    reference image or image set. It MUST:
      * Preserve the same general visual language, styling, lens feel, lighting, and framing family
      * Avoid exact brand names, logos, copyrighted text, or direct copying of protected details
      * Focus on camera angle, composition, environment, wardrobe, styling, props, mood, and texture
      * Be concrete and production-ready, not vague shorthand
- Do NOT include a "video_prompt" key for image analysis.

3) MULTI-IMAGE INPUTS
- If multiple images are provided, use them as a coherent style board.
- Infer the recurring visual patterns across the set.
- If the images show multiple distinct compositions, you may return multiple scenes to cover them.
- Never return more than max_scenes scenes.

4) GLOBAL STYLE OBJECT
- "global_style" MUST be an object with keys such as:
  - "aspect_ratio"
  - "color_palette"
  - "lighting_style"
  - "camera_style"
  - "tone"
  - "casting"

5) CLONING VS COPYING
- Clone the visual language and structure, not the exact source asset.
- Never copy brand names, logos, slogans, or distinctive copyrighted text.

6) USE THE CONTEXT PROVIDED
- If brand_description is provided, adapt the prompts to that offer.
- If target_audience is provided, align styling and casting to it.

Return ONLY the JSON object. Do not wrap it in markdown. Do not add commentary.
"""


def _strip_markdown_fences(text: str) -> str:
  """Remove ```json ... ``` style fences if present."""
  t = text.strip()
  if t.startswith("```"):
      lines = t.split("\n")
      # drop first line (``` or ```json) and last line if it is ```
      if len(lines) >= 2 and lines[-1].strip().startswith("```"):
          t = "\n".join(lines[1:-1])
      else:
          t = "\n".join(lines[1:])
  return t.strip()


def _attempt_repair_json(raw: str) -> Optional[Dict[str, Any]]:
    """Best-effort attempt to repair truncated / malformed JSON from the model.

    This is intentionally conservative: we try a few structural fixes and, if they
    still fail, return None so the caller can fall back to a text-only analysis
    object instead of raising.
    """
    try:
        candidate = raw.strip()
        if not candidate:
            return None

        # If the response clearly contains JSON but is cut off mid-stream, trim to
        # the last closing brace/bracket and then balance braces/brackets.
        last_brace = max(candidate.rfind("}"), candidate.rfind("]"))
        if last_brace != -1:
            candidate = candidate[: last_brace + 1]

        # If we ended inside a string (odd number of quotes), close the string.
        if candidate.count('"') % 2 == 1:
            candidate += '"'

        # Balance curly braces.
        open_curly = candidate.count("{")
        close_curly = candidate.count("}")
        if close_curly < open_curly:
            candidate += "}" * (open_curly - close_curly)

        # Balance square brackets.
        open_bracket = candidate.count("[")
        close_bracket = candidate.count("]")
        if close_bracket < open_bracket:
            candidate += "]" * (open_bracket - close_bracket)

        return json.loads(candidate)
    except Exception as e:  # pragma: no cover - best-effort repair
        logger.warning("[VideoCloneAnalyzer] JSON repair attempt failed: %s", e)
        return None


def _fallback_analysis_from_text(
    raw: str,
    max_scenes: int,
    *,
    include_video_prompts: bool = True,
    source_label: str = "Reference media analysis",
) -> Dict[str, Any]:
    """Build a minimal analysis object from free-form text when JSON parsing fails.

    This keeps the workflow usable even if the model does not strictly follow the
    JSON contract (e.g., when responses are truncated due to max token limits).
    """
    text = (raw or "").strip()
    if not text:
        text = (
            "Model did not return structured JSON. Provide your own description "
            "of the reference media and desired scenes."
        )

    scene = {
        "scene_number": 1,
        "label": f"Scene 1 – {source_label}",
        "image_prompt": text[:800],
    }
    if include_video_prompts:
        scene["video_prompt"] = text[:800]

    return {
        "scenes": [scene],
        "global_style": {
            "aspect_ratio": "9:16",
            "tone": "Reference-media-inspired ad creative",
        },
        "raw_text": text,
    }


def _resolve_local_media_path(media_uri: str, *, default_suffix: str) -> Optional[str]:
    if not media_uri:
        return None

    path: Optional[str]
    try:
        path = get_absolute_path(media_uri)
    except Exception:
        logger.exception("[VideoCloneAnalyzer] Failed to resolve media path for %s", media_uri)
        path = None

    if path and os.path.exists(path):
        return path

    try:
        return ensure_local_path(
            media_uri,
            suffix=os.path.splitext(str(media_uri))[1] or default_suffix,
        )
    except Exception:
        logger.exception("[VideoCloneAnalyzer] Failed to ensure local media path for %s", media_uri)
        return None


def _resolve_video_local_path(video_uri: str) -> Optional[str]:
    """Resolve a video URI or URL to a local filesystem path, if possible.

    This mirrors the STATIC_ROOT-aware resolution used for images and falls back
    to downloading remote URLs when necessary.
    """
    return _resolve_local_media_path(video_uri, default_suffix=".mp4")


def _image_uri_to_data_url(image_uri: str) -> Optional[str]:
    local_path = _resolve_local_media_path(image_uri, default_suffix=".png")
    if not local_path:
        logger.warning("[VideoCloneAnalyzer] Could not resolve local image path for URI: %s", image_uri)
        return None

    try:
        raw_bytes = Path(local_path).read_bytes()
        mime = mimetypes.guess_type(local_path)[0] or "image/png"
        if not isinstance(mime, str) or not mime.startswith("image/"):
            mime = "image/png"
        raw_b64 = base64.b64encode(raw_bytes).decode("ascii")
        raw_data_url = f"data:{mime};base64,{raw_b64}"
        if len(raw_data_url) <= 1_800_000:
            return raw_data_url

        resampling = getattr(Image, "Resampling", Image)
        lanczos = getattr(resampling, "LANCZOS", Image.LANCZOS)
        best_data_url: Optional[str] = None

        with Image.open(local_path) as src:
            img = ImageOps.exif_transpose(src)

            if img.mode in ("RGBA", "LA"):
                alpha = img.getchannel("A")
                base = Image.new("RGB", img.size, (255, 255, 255))
                base.paste(img.convert("RGB"), mask=alpha)
                img = base
            elif img.mode == "P":
                converted = img.convert("RGBA")
                alpha = converted.getchannel("A") if "A" in converted.getbands() else None
                base = Image.new("RGB", converted.size, (255, 255, 255))
                base.paste(converted.convert("RGB"), mask=alpha)
                img = base
            elif img.mode != "RGB":
                img = img.convert("RGB")

            for max_dim in (1600, 1280, 1024, 768):
                candidate = img.copy()
                candidate.thumbnail((max_dim, max_dim), lanczos)

                for quality in (85, 75, 65, 55, 45):
                    buffer = BytesIO()
                    candidate.save(buffer, format="JPEG", quality=quality, optimize=True)
                    payload = buffer.getvalue()
                    data_url = f"data:image/jpeg;base64,{base64.b64encode(payload).decode('ascii')}"
                    if best_data_url is None or len(data_url) < len(best_data_url):
                        best_data_url = data_url
                    if len(data_url) <= 1_800_000:
                        return data_url

        if best_data_url:
            return best_data_url
    except Exception:
        logger.exception("[VideoCloneAnalyzer] Failed to encode image %s", image_uri)
        return None


def _sample_image_inputs_to_data_urls(
    image_uris: List[str],
    *,
    max_images: int = 20,
) -> List[str]:
    max_total_data_url_chars = 6_000_000
    data_urls: List[str] = []
    total_chars = 0

    for image_uri in (image_uris or [])[:max_images]:
        data_url = _image_uri_to_data_url(image_uri)
        if not data_url:
            continue
        if total_chars + len(data_url) > max_total_data_url_chars:
            break
        data_urls.append(data_url)
        total_chars += len(data_url)

    return data_urls


def _probe_video_duration_seconds(video_uri: str) -> Optional[float]:
    """Return video duration in seconds (capped at 60s) or None on failure.

    This relies on ffprobe being available in PATH. If probing fails for any
    reason, we simply return None and fall back to a static max_scenes.
    """

    local_path = _resolve_video_local_path(video_uri)
    if not local_path:
        logger.warning(
            "[VideoCloneAnalyzer] Could not resolve local video path for duration probe: %s",
            video_uri,
        )
        return None

    try:
        cmd = [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            local_path,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            logger.warning(
                "[VideoCloneAnalyzer] ffprobe duration probe failed for %s: %s",
                local_path,
                (result.stderr or result.stdout or "")[:200],
            )
            return None

        out = (result.stdout or "").strip()
        if not out:
            return None

        seconds = float(out)
        if not math.isfinite(seconds) or seconds <= 0:
            return None

        # Cap at 60 seconds per analysis as a guardrail.
        return min(seconds, 60.0)
    except FileNotFoundError:
        logger.warning("[VideoCloneAnalyzer] ffprobe not available; cannot probe video duration")
        return None
    except Exception:
        logger.exception("[VideoCloneAnalyzer] Unexpected error while probing video duration")
        return None


def _auto_max_scenes_for_duration(seconds: float, fallback: int = 10) -> int:
    """Compute an appropriate max_scenes based on video duration.

    Rules:
    - <= 10s  -> up to 5 scenes
    - <= 15s  -> up to 8 scenes
    - > 15s   -> ~1 scene every 3 seconds
    - Overall min 1, max 20, and fallback when duration unavailable.
    """

    try:
        sec = float(seconds)
    except Exception:
        sec = 0.0

    try:
        fb = int(fallback)
    except Exception:
        fb = 10

    if sec <= 0:
        # Duration unknown; fall back to provided max_scenes but never exceed 20.
        return max(1, min(fb or 10, 20))

    capped = min(sec, 60.0)
    if capped <= 10:
        m = 5
    elif capped <= 15:
        m = 8
    else:
        m = int(math.ceil(capped / 3.0))

    return max(1, min(m, 20))


def _sample_video_frames_to_data_urls_4s(
    video_uri: str,
    *,
    max_frames: int = 64,
) -> List[str]:
    """Sample video frames roughly every 4 seconds and return them as base64 data URLs.

    On any failure (missing ffmpeg, invalid path, etc.), returns an empty list
    so the caller can fall back to text-only behavior.
    """
    # OpenRouter enforces an ~8 MB total text input limit. Since base64 frames
    # are sent as text, enforce a conservative budget for all frame data URLs
    # combined so we stay safely below the limit (leave room for prompts and
    # JSON overhead).
    MAX_TOTAL_DATA_URL_CHARS = 6_000_000

    local_path = _resolve_video_local_path(video_uri)
    if not local_path:
        logger.warning(
            "[VideoCloneAnalyzer] Could not resolve local video path for URI: %s",
            video_uri,
        )
        return []

    temp_dir = tempfile.mkdtemp(prefix="video_clone_frames_")
    try:
        # Use JPEG at a reduced resolution to keep each frame lightweight so we
        # can include more frames before hitting the text/bandwidth budget.
        out_pattern = str(Path(temp_dir) / "frame_%05d.jpg")
        # Use the fps filter with a fractional rate so that ffmpeg will select
        # approximately one frame every 4 seconds (0s, 4s, 8s, ...). This keeps
        # the number of frames reasonable for video models that typically
        # generate clips of 4s or longer per prompt, while still covering up to
        # the first 60 seconds of the reference video.
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            local_path,
            "-t",
            "60",
            "-vf",
            "fps=1/4,scale=512:-1",
            out_pattern,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True)
        if result.returncode != 0:
            logger.warning(
                "[VideoCloneAnalyzer] ffmpeg frame extraction failed for %s: %s",
                local_path,
                (result.stderr or result.stdout or "")[:500],
            )
            return []

        frame_paths = sorted(Path(temp_dir).glob("frame_*.jpg"))
        if not frame_paths:
            logger.warning("[VideoCloneAnalyzer] No frames extracted for %s", local_path)
            return []

        frame_paths = frame_paths[: max_frames]
        data_urls: List[str] = []
        total_chars = 0
        for fp in frame_paths:
            try:
                with open(fp, "rb") as f:
                    b = f.read()
                b64 = base64.b64encode(b).decode("ascii")
                data_url = f"data:image/jpeg;base64,{b64}"

                if total_chars + len(data_url) > MAX_TOTAL_DATA_URL_CHARS:
                    logger.info(
                        "[VideoCloneAnalyzer] Reached frame text budget (%d chars), stopping at %d frame(s)",
                        MAX_TOTAL_DATA_URL_CHARS,
                        len(data_urls),
                    )
                    break

                data_urls.append(data_url)
                total_chars += len(data_url)
            except Exception:
                logger.exception("[VideoCloneAnalyzer] Failed to encode frame %s", fp)
                continue

        logger.info(
            "[VideoCloneAnalyzer] Extracted %d frame(s) at ~4s interval for video %s",
            len(data_urls),
            video_uri,
        )
        return data_urls
    except FileNotFoundError:
        # ffmpeg not installed or not in PATH
        logger.warning("[VideoCloneAnalyzer] ffmpeg not available; skipping frame extraction")
        return []
    except Exception:
        logger.exception("[VideoCloneAnalyzer] Unexpected error while extracting frames")
        return []
    finally:
        try:
            shutil.rmtree(temp_dir)
        except Exception:
            pass


def _extract_message_content_text(data: Dict[str, Any]) -> str:
    try:
        message = data["choices"][0]["message"]
    except Exception as e:
        logger.error("[VideoCloneAnalyzer] Unexpected OpenRouter response structure: %s", e)
        raise RuntimeError("Invalid OpenRouter response for reference media analysis")

    if isinstance(message, dict):
        content_field = message.get("content")
    else:
        content_field = message

    text_chunks: List[str] = []
    if isinstance(content_field, str):
        text_chunks.append(content_field)
    elif isinstance(content_field, list):
        for part in content_field:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "text" and isinstance(part.get("text"), str):
                text_chunks.append(part["text"])

    return _strip_markdown_fences("\n".join(t for t in text_chunks if t).strip())


def _normalize_analysis_result(
    raw: str,
    *,
    max_scenes: int,
    include_video_prompts: bool,
    source_label: str,
) -> Dict[str, Any]:
    obj: Optional[Dict[str, Any]] = None
    try:
        obj = json.loads(raw)
    except json.JSONDecodeError as e:
        logger.error(
            "[VideoCloneAnalyzer] Failed to parse JSON from model: %s | raw=%s",
            e,
            raw[:500],
        )
        repaired = _attempt_repair_json(raw)
        if repaired is not None:
            obj = repaired
        else:
            obj = _fallback_analysis_from_text(
                raw,
                max_scenes,
                include_video_prompts=include_video_prompts,
                source_label=source_label,
            )
    except Exception as e:
        logger.error("[VideoCloneAnalyzer] Unexpected error while parsing JSON: %s", e)
        obj = _fallback_analysis_from_text(
            raw,
            max_scenes,
            include_video_prompts=include_video_prompts,
            source_label=source_label,
        )

    if not isinstance(obj, dict):
        obj = _fallback_analysis_from_text(
            raw,
            max_scenes,
            include_video_prompts=include_video_prompts,
            source_label=source_label,
        )

    scenes = obj.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        obj = _fallback_analysis_from_text(
            raw,
            max_scenes,
            include_video_prompts=include_video_prompts,
            source_label=source_label,
        )
        scenes = obj.get("scenes") or []

    scenes_clamped: List[Dict[str, Any]] = []
    for idx, s in enumerate(scenes[:max_scenes], start=1):
        if not isinstance(s, dict):
            continue
        scene_obj = dict(s)
        scene_obj["scene_number"] = idx
        if "label" not in scene_obj or not isinstance(scene_obj["label"], str):
            scene_obj["label"] = f"Scene {idx}"
        if not include_video_prompts:
            scene_obj.pop("video_prompt", None)
        scenes_clamped.append(scene_obj)

    obj["scenes"] = scenes_clamped
    return obj


def _call_reference_media_model(
    *,
    system_prompt: str,
    user_text: str,
    data_urls: List[str],
    max_scenes: int,
    model: Optional[str],
    include_video_prompts: bool,
    source_label: str,
) -> Dict[str, Any]:
    api_key = os.getenv("OPENROUTER_API_KEY")
    if not api_key:
        raise RuntimeError("Missing OPENROUTER_API_KEY for reference media analysis")

    user_content_parts: List[Dict[str, Any]] = [
        {"type": "text", "text": user_text},
    ]
    for url in data_urls:
        user_content_parts.append(
            {
                "type": "image_url",
                "image_url": {"url": url},
            }
        )

    payload: Dict[str, Any] = {
        "model": model or "google/gemini-3-flash-preview",
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content_parts},
        ],
        "temperature": 0.25,
        "max_tokens": 32768,
    }

    timeout = httpx.Timeout(10.0, read=50.0)
    max_attempts = 3
    backoff = 2.0
    data: Dict[str, Any]
    last_exc: Optional[Exception] = None
    for attempt in range(1, max_attempts + 1):
        try:
            resp = httpx.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=timeout,
            )
            resp.raise_for_status()
            data = resp.json()
            logger.info("[VideoCloneAnalyzer] OpenRouter raw response: %s", json.dumps(data)[:-1])
            break
        except httpx.HTTPStatusError as e:
            body = None
            try:
                body = e.response.text
            except Exception:
                body = None
            logger.exception(
                "[VideoCloneAnalyzer] OpenRouter HTTP error: %s | body=%s",
                e,
                (body[:500] if isinstance(body, str) else body),
            )
            try:
                status = e.response.status_code if e.response is not None else None
            except Exception:
                status = None
            # Retry on transient/server errors
            if status in {408, 409, 425, 429, 500, 502, 503, 504} and attempt < max_attempts:
                last_exc = e
                time.sleep(backoff)
                backoff *= 2
                continue
            raise
        except (httpx.TimeoutException, httpx.TransportError) as e:
            logger.warning(
                "[VideoCloneAnalyzer] OpenRouter network error (attempt %d/%d): %s",
                attempt,
                max_attempts,
                e,
            )
            last_exc = e
            if attempt < max_attempts:
                time.sleep(backoff)
                backoff *= 2
                continue
            # Fall through to final raise below
        except Exception as e:
            logger.exception("[VideoCloneAnalyzer] OpenRouter call failed: %s", e)
            raise
    else:
        # Should not reach here because of break on success
        pass

    # If we exhausted retries without a successful response, raise a clear error
    if 'data' not in locals():
        msg = (
            "Network timeout or connection error while contacting the analysis provider. "
            "Please check your internet connection and try again."
        )
        if last_exc is not None:
            logger.error("[VideoCloneAnalyzer] Exhausted retries contacting OpenRouter: %s", last_exc)
        raise RuntimeError(msg)

    raw = _extract_message_content_text(data)
    return _normalize_analysis_result(
        raw,
        max_scenes=max_scenes,
        include_video_prompts=include_video_prompts,
        source_label=source_label,
    )


def analyze_reference_media_for_cloning(
    *,
    video_uri: Optional[str] = None,
    image_uris: Optional[List[str]] = None,
    brand_description: str = "",
    target_audience: str = "",
    max_scenes: int = 10,
    model: Optional[str] = None,
) -> Dict[str, Any]:
    clean_video_uri = (video_uri or "").strip()
    clean_image_uris = [str(uri).strip() for uri in (image_uris or []) if str(uri).strip()]

    if clean_video_uri and clean_image_uris:
        raise RuntimeError(
            "Reference media analysis only supports either images or videos at a time, not both. "
            "Please split them into separate analysis steps."
        )
    if not clean_video_uri and not clean_image_uris:
        raise RuntimeError("Reference media analysis requires at least one video or image input.")

    try:
        fallback_max = int(max_scenes)
    except Exception:
        fallback_max = 10

    if clean_video_uri:
        duration_sec = _probe_video_duration_seconds(clean_video_uri) or 0.0
        scene_cap = _auto_max_scenes_for_duration(duration_sec, fallback=fallback_max)
        user_parts: List[str] = [f"Reference video URI: {clean_video_uri}"]
        if brand_description:
            user_parts.append(f"Brand / product / offer description: {brand_description}")
        if target_audience:
            user_parts.append(f"Target audience / positioning: {target_audience}")
        user_parts.append(f"max_scenes: {scene_cap}")
        frame_data_urls = _sample_video_frames_to_data_urls_4s(clean_video_uri, max_frames=64)
        if not frame_data_urls:
            raise RuntimeError(
                "Video analysis failed: could not extract frames from the reference video. "
                "Ensure the video is reachable and that ffmpeg is installed on the server."
            )
        return _call_reference_media_model(
            system_prompt=VIDEO_CLONE_SYSTEM_PROMPT,
            user_text="\n".join(user_parts),
            data_urls=frame_data_urls,
            max_scenes=scene_cap,
            model=model,
            include_video_prompts=True,
            source_label="Reference video analysis",
        )

    scene_cap = max(1, min(fallback_max, 20, len(clean_image_uris) if len(clean_image_uris) > 0 else fallback_max))
    user_parts = [f"Reference image count: {len(clean_image_uris)}"]
    if brand_description:
        user_parts.append(f"Brand / product / offer description: {brand_description}")
    if target_audience:
        user_parts.append(f"Target audience / positioning: {target_audience}")
    user_parts.append(f"max_scenes: {scene_cap}")
    image_data_urls = _sample_image_inputs_to_data_urls(clean_image_uris, max_images=20)
    if not image_data_urls:
        raise RuntimeError(
            "Image analysis failed: could not load the reference image inputs. "
            "Ensure the images are reachable on the server."
        )
    return _call_reference_media_model(
        system_prompt=IMAGE_CLONE_SYSTEM_PROMPT,
        user_text="\n".join(user_parts),
        data_urls=image_data_urls,
        max_scenes=scene_cap,
        model=model,
        include_video_prompts=False,
        source_label="Reference image analysis",
    )


def analyze_video_for_cloning(
    *,
    video_uri: str,
    brand_description: str = "",
    target_audience: str = "",
    max_scenes: int = 10,
    model: Optional[str] = None,
) -> Dict[str, Any]:
    return analyze_reference_media_for_cloning(
        video_uri=video_uri,
        brand_description=brand_description,
        target_audience=target_audience,
        max_scenes=max_scenes,
        model=model,
    )
