"""
Component Arranger Agent

A lightweight LLM agent that arranges workflow components based on user intent.
Instead of generating complex PlanV2 graphs, this agent simply returns an ordered
array of step kinds from the manual builder's vocabulary.

The deterministic compiler (workflow_spec_compiler.py) then handles all graph construction.
"""

from __future__ import annotations

import json
import os
import logging
from typing import List, Optional, Dict, Any

logger = logging.getLogger(__name__)


def _default_title_description_for_kind(kind: str) -> Dict[str, str]:
    """Canonical generic titles/descriptions for each step kind.

    These should describe what the step DOES, not a specific workflow.
    """
    k = str(kind or "").strip().lower()
    if k == "upload":
        return {
            "title": "Upload Media",
            "description": "Upload the media files you want to use as inputs.",
        }
    if k == "analyze_video":
        return {
            "title": "Analyze Reference Media",
            "description": "Analyze reference media into structured prompts for downstream generation.",
        }
    if k == "generate":
        return {
            "title": "Generate Images",
            "description": "Generate images from text prompts.",
        }
    if k == "style":
        return {
            "title": "Apply Styles",
            "description": "Apply styles or transformations to your uploaded media.",
        }
    if k == "blend":
        return {
            "title": "Blend / Composite Images",
            "description": "Blend or composite multiple images into a single result.",
        }
    if k == "editor":
        return {
            "title": "Editor",
            "description": "Open the editor to refine selections, masks, or timing.",
        }
    if k == "upscale":
        return {
            "title": "Upscale Images",
            "description": "Increase image resolution and enhance details.",
        }
    if k == "video_generate":
        return {
            "title": "Generate Video",
            "description": "Generate videos from text prompts.",
        }
    if k == "video_style":
        return {
            "title": "Style Video",
            "description": "Animate or stylize images into videos.",
        }
    if k == "video_character_replace":
        return {
            "title": "Character Replacement (Kling)",
            "description": "Transfer motion from a reference video onto a reference image.",
        }
    if k == "video_lipsync":
        return {
            "title": "Lip Sync Video",
            "description": "Sync lip movements in a video to an audio track.",
        }
    if k == "auto_caption":
        return {
            "title": "Auto Caption Video",
            "description": "Automatically add captions/subtitles to videos.",
        }
    if k == "tts":
        return {
            "title": "Generate Voice",
            "description": "Generate audio from text using AI voices.",
        }
    if k == "download":
        return {
            "title": "Download Results",
            "description": "Download your generated results.",
        }
    return {"title": "Step", "description": ""}


def _has_product_photo_asset_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False

    product_photo_keywords = [
        "my product photos",
        "my product photo",
        "my product images",
        "my product image",
        "my product pictures",
        "my catalog photos",
        "my catalog images",
        "our product photos",
        "our product images",
        "product photos",
        "product images",
        "product pictures",
    ]
    return any(k in req for k in product_photo_keywords)


def _has_explicit_image_reference_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False

    explicit_reference_keywords = [
        "reference image",
        "reference images",
        "reference photo",
        "reference photos",
        "use my images as reference",
        "use my photos as reference",
        "using my images as reference",
        "using my photos as reference",
        "analyze my images",
        "analyze my photos",
        "same style as my images",
        "same style as my photos",
        "style of my images",
        "style of my photos",
        "inspired by my images",
        "inspired by my photos",
        "match my images",
        "match my photos",
    ]
    return any(k in req for k in explicit_reference_keywords)


def _is_product_photo_video_style_ads_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False

    tokens = set(req.replace(",", " ").replace(".", " ").split())
    has_video = any(token in tokens for token in {"video", "videos", "clip", "clips"}) or any(
        k in req
        for k in [
            "reference video",
            "reference videos",
            "my video",
            "my videos",
            "video style",
            "style of the video",
            "style of my video",
        ]
    )
    has_ads = any(
        k in req
        for k in [
            "ad",
            "ads",
            "advert",
            "commercial",
            "promo",
            "promotion",
            "tiktok",
            "reels",
        ]
    )
    return _has_product_photo_asset_intent(user_request) and has_video and has_ads


def _infer_analysis_media_modes(user_request: str, step_configs: List[Dict[str, Any]]) -> List[str]:
    req = (user_request or "").lower()
    if not req:
        return ["video"] if any(str(s.get("kind") or "") == "analyze_video" for s in (step_configs or [])) else []

    image_ref_keywords = [
        "reference image",
        "reference images",
        "reference photo",
        "reference photos",
        "use my images as reference",
        "use my photos as reference",
        "using my images as reference",
        "using my photos as reference",
        "analyze my images",
        "analyze my photos",
        "same style as my images",
        "same style as my photos",
        "style of my images",
        "style of my photos",
        "inspired by my images",
        "inspired by my photos",
        "match my images",
        "match my photos",
        "given images",
        "given image",
    ]
    video_ref_keywords = [
        "reference video",
        "reference videos",
        "from video",
        "from videos",
        "using video",
        "using videos",
        "product video",
        "product videos",
        "my video",
        "my videos",
        "given video",
        "given videos",
        "clip",
        "clips",
    ]
    analysis_keywords = [
        "analyze",
        "analysis",
        "reference media",
        "reference",
        "clone",
        "recreate",
        "inspired by",
        "based on",
        "same style",
        "match the style",
        "style reference",
        "turn into ad",
        "turn into ads",
    ]

    has_analysis_intent = any(k in req for k in analysis_keywords) or any(str(s.get("kind") or "") == "analyze_video" for s in (step_configs or []))
    if not has_analysis_intent:
        return []

    has_image = _has_explicit_image_reference_intent(user_request) or any(k in req for k in image_ref_keywords)
    has_video = any(k in req for k in video_ref_keywords)

    if has_image and has_video:
        image_pos = min((req.find(k) for k in image_ref_keywords if k in req), default=10**9)
        video_pos = min((req.find(k) for k in video_ref_keywords if k in req), default=10**9)
        return ["image", "video"] if image_pos <= video_pos else ["video", "image"]
    if has_image:
        return ["image"]
    if has_video or _is_reference_video_ads_intent(user_request):
        return ["video"]

    upload_steps = [s for s in (step_configs or []) if str(s.get("kind") or "") == "upload"]
    inferred: List[str] = []
    for step in upload_steps[:2]:
        allowed = [str(v).lower() for v in (step.get("allowed_file_types") or []) if isinstance(v, str)]
        if allowed == ["video"]:
            inferred.append("video")
        elif allowed == ["image"]:
            inferred.append("image")
    if inferred:
        return inferred[:2]

    return ["video"]


def _take_first_matching_config(
    configs: List[Dict[str, Any]],
    predicate,
) -> Optional[Dict[str, Any]]:
    for idx, config in enumerate(configs):
        if predicate(config):
            return configs.pop(idx)
    return None


def _preserve_first_kind_config(
    configs: List[Dict[str, Any]],
    kind: str,
    fallback: Dict[str, Any],
) -> Dict[str, Any]:
    existing = _take_first_matching_config(configs, lambda s: str(s.get("kind") or "") == kind)
    merged = dict(fallback)
    if existing is not None:
        merged.update(dict(existing))
    merged["kind"] = kind
    return merged


def _normalize_upload_file_types(allowed_file_types: List[str]) -> List[str]:
    normalized = [str(v).lower() for v in (allowed_file_types or []) if isinstance(v, str)]
    has_audio = "audio" in normalized
    if has_audio:
        ordered: List[str] = []
        for value in normalized:
            if value not in ordered:
                ordered.append(value)
        return ordered
    return ["image", "video"]


def _build_upload_config(
    upload_pool: List[Dict[str, Any]],
    allowed_file_types: List[str],
    max_files: int,
) -> Dict[str, Any]:
    desired_allowed = _normalize_upload_file_types(allowed_file_types)
    upload_config = _take_first_matching_config(
        upload_pool,
        lambda s: any(
            str(v).lower() in desired_allowed
            for v in (s.get("allowed_file_types") or [])
            if isinstance(v, str)
        ) or not s.get("allowed_file_types"),
    )
    if upload_config is None:
        upload_config = {"kind": "upload"}
    else:
        upload_config = dict(upload_config)

    upload_config["allowed_file_types"] = desired_allowed
    if not isinstance(upload_config.get("max_files"), int) or int(upload_config.get("max_files") or 0) <= 0:
        upload_config["max_files"] = max_files
    return upload_config


def _build_analysis_block(
    media_mode: str,
    *,
    analysis_pool: List[Dict[str, Any]],
    generate_pool: List[Dict[str, Any]],
    video_style_pool: List[Dict[str, Any]],
    video_generate_pool: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    analysis_config = _take_first_matching_config(analysis_pool, lambda s: str(s.get("kind") or "") == "analyze_video")
    if analysis_config is None:
        analysis_config = {"kind": "analyze_video"}
    else:
        analysis_config = dict(analysis_config)
    analysis_config["media_mode"] = media_mode

    generate_config = _take_first_matching_config(generate_pool, lambda s: str(s.get("kind") or "") == "generate")
    if generate_config is None:
        generate_config = {"kind": "generate"}
    else:
        generate_config = dict(generate_config)

    block: List[Dict[str, Any]] = [analysis_config, generate_config]

    if media_mode == "video":
        video_style_config = _take_first_matching_config(
            video_style_pool,
            lambda s: str(s.get("kind") or "") == "video_style",
        )
        if video_style_config is None:
            video_style_config = _take_first_matching_config(
                video_generate_pool,
                lambda s: str(s.get("kind") or "") == "video_generate",
            )
        if video_style_config is None:
            video_style_config = {"kind": "video_style"}
        else:
            video_style_config = dict(video_style_config)
        video_style_config["kind"] = "video_style"
        block.append(video_style_config)

    return block


def _build_product_photo_video_style_ads_flow(
    step_configs: List[Dict[str, Any]],
    user_request: str,
) -> List[Dict[str, Any]]:
    upload_pool = [dict(s) for s in (step_configs or []) if str(s.get("kind") or "") == "upload"]
    preserved_configs = [dict(s) for s in (step_configs or []) if isinstance(s, dict)]

    upload_config = _build_upload_config(upload_pool, ["image", "video"], 16)

    generate_config = _preserve_first_kind_config(
        preserved_configs,
        "generate",
        {"kind": "generate", "prompt": user_request},
    )
    style_config = _preserve_first_kind_config(
        preserved_configs,
        "style",
        {"kind": "style", "prompt": user_request},
    )
    analysis_config = _preserve_first_kind_config(
        preserved_configs,
        "analyze_video",
        {"kind": "analyze_video"},
    )
    analysis_config["media_mode"] = "video"
    video_style_config = _take_first_matching_config(
        preserved_configs,
        lambda s: str(s.get("kind") or "") == "video_style",
    )
    if video_style_config is None:
        video_style_config = _take_first_matching_config(
            preserved_configs,
            lambda s: str(s.get("kind") or "") == "video_generate",
        )
    if video_style_config is None:
        video_style_config = {"kind": "video_style", "prompt": user_request}
    else:
        video_style_config = dict(video_style_config)
    video_style_config["kind"] = "video_style"
    editor_config = _preserve_first_kind_config(preserved_configs, "editor", {"kind": "editor"})
    download_config = _preserve_first_kind_config(preserved_configs, "download", {"kind": "download"})

    return [
        upload_config,
        generate_config,
        style_config,
        analysis_config,
        video_style_config,
        editor_config,
        download_config,
    ]


def _normalize_analysis_blocks(step_configs: List[Dict[str, Any]], user_request: str) -> List[Dict[str, Any]]:
    result = [dict(s) for s in (step_configs or []) if isinstance(s, dict) and s.get("kind")]
    if not result:
        return result

    if _is_product_photo_video_style_ads_intent(user_request):
        return result

    requested_modes = _infer_analysis_media_modes(user_request, result)
    analyze_count = sum(1 for s in result if str(s.get("kind") or "") == "analyze_video")
    if not requested_modes and analyze_count == 0:
        return result

    if not requested_modes:
        requested_modes = []
        for idx, step in enumerate(result):
            if str(step.get("kind") or "") != "analyze_video":
                continue
            media_mode = str(step.get("media_mode") or "").lower().strip()
            if media_mode not in {"image", "video"}:
                media_mode = "video"
                if idx > 0 and str(result[idx - 1].get("kind") or "") == "upload":
                    allowed = [str(v).lower() for v in (result[idx - 1].get("allowed_file_types") or []) if isinstance(v, str)]
                    if allowed == ["image"]:
                        media_mode = "image"
            requested_modes.append(media_mode)

    requested_modes = requested_modes[:2]
    if not requested_modes:
        return result

    preserved_suffix = [dict(s) for s in result if str(s.get("kind") or "") in {"tts", "auto_caption", "editor", "download"}]
    deduped_suffix: List[Dict[str, Any]] = []
    seen_terminal: set[str] = set()
    for step in preserved_suffix:
        kind = str(step.get("kind") or "")
        if kind in seen_terminal and kind in {"tts", "auto_caption", "editor", "download"}:
            continue
        seen_terminal.add(kind)
        deduped_suffix.append(step)

    upload_pool = [dict(s) for s in result if str(s.get("kind") or "") == "upload"]
    analysis_pool = [dict(s) for s in result if str(s.get("kind") or "") == "analyze_video"]
    generate_pool = [dict(s) for s in result if str(s.get("kind") or "") == "generate"]
    video_style_pool = [dict(s) for s in result if str(s.get("kind") or "") == "video_style"]
    video_generate_pool = [dict(s) for s in result if str(s.get("kind") or "") == "video_generate"]

    upload_allowed = ["image", "video"] if len(set(requested_modes)) > 1 else ([requested_modes[0]] if requested_modes else ["image"])
    upload_max_files = 16 if upload_allowed == ["image", "video"] else (1 if upload_allowed == ["video"] else 12)
    upload_config = _build_upload_config(upload_pool, upload_allowed, upload_max_files)

    normalized: List[Dict[str, Any]] = [upload_config]
    for media_mode in requested_modes:
        normalized.extend(
            _build_analysis_block(
                media_mode,
                analysis_pool=analysis_pool,
                generate_pool=generate_pool,
                video_style_pool=video_style_pool,
                video_generate_pool=video_generate_pool,
            )
        )

    has_download = any(str(s.get("kind") or "") == "download" for s in deduped_suffix)
    normalized.extend([s for s in deduped_suffix if str(s.get("kind") or "") != "download"])
    if has_download:
        normalized.append(next(s for s in deduped_suffix if str(s.get("kind") or "") == "download"))
    else:
        normalized.append({"kind": "download"})
    return normalized


def _apply_generic_title_description(config: Dict[str, Any]) -> Dict[str, Any]:
    """Force canonical titles per kind while preserving explicit descriptions when provided."""
    try:
        if not isinstance(config, dict):
            return config
        kind = str(config.get("kind") or "")
        defaults = _default_title_description_for_kind(kind)
        out = dict(config)
        out["title"] = defaults.get("title", out.get("title") or "")
        out["description"] = out.get("description") or defaults.get("description", "")
        return out
    except Exception:
        return config

# The valid step kinds that match the manual builder
VALID_STEP_KINDS = [
    "upload",
    "analyze_video",
    "generate",
    "style",
    "blend",
    "editor",
    "upscale",
    "video_generate",
    "video_style",
    "video_character_replace",
    "video_lipsync",
    "auto_caption",
    "tts",
    "download",
]

ARRANGER_SYSTEM_PROMPT = """You are a workflow component arranger. Your job is to arrange workflow components AND provide step configurations based on user intent.

## HIGHEST PRIORITY: Explainer / Storyboard / Educational Video Workflows

BEFORE reading any other rules, check if the user is asking for an explainer video, storyboard video, educational video, tutorial video, or step-by-step video about a TOPIC (not their own photos/videos).

Keywords that trigger this pattern: "explainer video", "storyboard", "educational video", "tutorial video", "how X works", "journey of", "explain how", "teach about", "learn about", "animated explainer".

If YES, you MUST use this exact 5-step pattern (NO upload step, NO style step):
1. "generate" - Create storyboard images from TEXT. Use a multi-line prompt with "Scene 1: ...\nScene 2: ...\nScene 3: ..." format.
2. "tts" - Generate voiceover narration. Include the script in the "prompt" field.
3. "video_style" - Animate the generated images into video clips. Set "tool_name": "video.gen.image_to_video_batch".
4. "editor" - Let user arrange and trim the final video.
5. "download" - Download the result.

Do NOT add an "upload" step for explainer videos unless the user explicitly says they have their own images/videos to use.
Do NOT use "style" for explainer videos - use "generate" instead (pure text-to-image).

## Valid Component Kinds
- upload: Upload media from the user's device. Only include an upload step when the user clearly refers to THEIR OWN existing photos/videos or files (e.g., "my photos", "my video", "images I upload", "this clip"), or when another rule below explicitly requires upload (auto_caption, video_lipsync, etc).
  For image-only workflows, use images; for video workflows (like auto-captioning), use videos. You MUST set allowed_file_types appropriately (e.g., ["image"], ["video"], or both when truly needed).
- analyze_video: Analyze uploaded reference media and turn it into structured scene prompts for downstream generation. It may analyze images or a single video. Use this when the user wants to create ads, scene recreations, or derivative content from reference media.
- generate: Pure text-to-image generation (no input images needed)
- style: Image-to-image stylization (requires uploaded images)
- blend: Blend/composite multiple images into a single result using AI (requires images from upload, style, or generate)
- editor: Open editor for user to draw selections/masks. Use this when the user needs to manually select regions, refine masks, or explicitly asks to edit/refine the visual result. Use this for requests like background removal or object removal; those operations are performed inside the editor.
- upscale: AI-powered image upscaling/super-resolution (requires images from upload, style, or generate)
- video_generate: Pure text-to-video generation (no input images needed)
- video_style: Image-to-video animation/stylization (requires uploaded or generated images). Also use this for character/face replacement in an existing video using a reference image (e.g., "character replacement", "face swap" requests); in that case the minimal pattern is: upload -> video_style -> download.
- video_lipsync: Lip sync an existing video clip to a separate audio or voiceover track (video-to-video). Use this when the user says things like "lip sync this video", "sync my video to this voiceover", or "match the lips to this audio". Minimal patterns are: upload -> video_lipsync -> download (when the user already has both video and audio) or upload -> tts -> video_lipsync -> download (when the user has a script but no audio yet).
- auto_caption: Add captions/subtitles to existing videos (video-to-video; requires existing video clips from uploads, video generation, or the media library)
- tts: Text-to-speech voice generation (no input images needed; turns text/script into audio)
- download: Download the final results (always last)

## Rules (CRITICAL)
1. "style" REQUIRES images before it - either from "upload" OR from a preceding "generate" step (it transforms existing images)
2. "video_style" REQUIRES images before it - either from "upload" OR from a preceding "generate" step (it animates existing images into videos)
3. "generate" does NOT need upload (it creates images from text prompts only)
4. "video_generate" does NOT need upload (it creates videos from text prompts only). Use this when the user asks for a video **only from text**, with no mention of using specific images as the visual reference.
5. "blend" REQUIRES images from either "upload" or "style" or "generate" (it combines existing images into one)
6. "analyze_video" REQUIRES an uploaded reference media step before it. You may create up to TWO analysis blocks total in a workflow: one for images and one for videos. They must not be contiguous. Each analysis block MUST be followed immediately by downstream generation steps: image-analysis => analyze_video -> generate ; video-analysis => analyze_video -> generate -> video_style. There must be AT MOST ONE upload step in the entire workflow; if both images and videos are needed, use a single upload step that allows both file types and let downstream steps use the relevant media. Only use IMAGE analysis when the images are explicit reference/style guides the user wants to recreate. Do NOT analyze the user's own product photos when those photos are the source assets for the ad; in that case prefer upload -> generate -> style. For mixed requests like product photos + a video style reference, prefer upload(image+video) -> generate -> style -> analyze_video -> video_style.
7. Include an "editor" step when manual selection or refinement is needed (for example, background/object removal requests, or complex compositing) or when the user explicitly asks to edit/refine visuals.
8. "upscale" needs images from either "upload" or "style" or "generate" (it enhances/enlarges images)
9. "download" is ALWAYS the last step
10. Pure audio / TTS-only workflows (just "tts" then "download") generally do NOT need an editor step.
11. When the user talks about improving or creating professional photos of their OWN products/brand (e.g., "my brand", "my product photos", "our product images") and does NOT mention "explainer", "storyboard", "tutorial", "educational", or "video about [topic]", prefer a workflow that starts with an "upload" step followed by a "style" or "upscale" step. However, if the request is for an explainer/storyboard/educational video, ALWAYS use the 5-step explainer pattern above instead. If the user only describes a desired scene, character, or event in general terms WITHOUT mentioning their own photos/videos or existing files (for example, "I want to create a video of a comedian on stage cracking jokes on a Nigerian wedding occasion."), treat this as a pure AI generation request (use "generate" and/or "video_generate") and DO NOT add an "upload" step unless another rule (like auto_caption or video_lipsync) explicitly requires it.
12. For auto_caption workflows (adding subtitles/auto captions to videos), when the user talks about "my video(s)" or existing uploads, you MUST include an "upload" step for videos before the "auto_caption" step (use allowed_file_types: ["video"] for that upload).
13. For lip sync workflows (syncing a video to a separate audio/voiceover track), you MUST include an "upload" step before "video_lipsync". When the user already has both video and audio, set allowed_file_types: ["video", "audio"]. When they have a script but no audio yet, add a "tts" step to generate the voiceover before "video_lipsync" (pattern: upload -> tts -> video_lipsync -> download).

## Output Format
Return a JSON object with:
- "steps": array of step objects, each with "kind" and optional config
- Every step MUST include a "description" field written as a short user-facing instruction for what the user should do in that step, tailored to the workflow request.
- Descriptions should explain the user action or purpose of the step in plain language, not just restate the step kind. Examples: "Upload your product photos and reference clips for the ad.", "Review the generated storyboard images and adjust the prompt if needed.", "Generate the final TikTok-ready video from the approved frames."
- Keep descriptions concise: usually one sentence, specific to the request, and focused on what the user should do or expect in that step.
- For "generate", "style", "video_generate", or "video_style" steps: include "prompt", "title", and "description".
- For "generate" steps that should produce multiple DEPENDENT images (different POVs/angles/variations of the SAME subject/scene), format the "prompt" as a SINGLE string containing multiple lines separated by "\n". Each line should describe ONE image in the sequence, in the order they should be generated.
- For "video_style" steps that should produce multiple DEPENDENT / SEQUENTIAL video clips from the same uploaded image(s), format the "prompt" as a SINGLE string containing multiple lines separated by "\n" (one line per clip, in order) and include a "tool_name" field set to "video.gen.image_to_video_sequential" so the compiler uses the sequential image-to-video tool.
- For "tts" steps: include "title", "description", and a "prompt" field that contains the script or text to read aloud.
- When the user's request already includes creative direction, product details, scenes, tone, audience, platform, offer, or visual style, expand generation prompts into fuller production-ready prompts instead of echoing the request verbatim.
- Do NOT leave creative-step prompts empty when the user has given enough intent. For `generate`, `style`, `video_generate`, `video_style`, and `tts`, draft a helpful starting prompt or script unless the user explicitly asked to fill it in manually.

## Explainer videos / storyboard workflows (REMINDER)

See the HIGHEST PRIORITY section at the top. For explainer/storyboard/educational/tutorial video requests:
- NO upload step (unless user explicitly has their own assets)
- Use "generate" (NOT "style") for creating storyboard images from text
- Use "tts" for voiceover
- Use "video_style" with "tool_name": "video.gen.image_to_video_batch" to animate images
- Use "editor" for arrangement
- Use "download" at the end

## Examples

All real outputs must still include a `description` field for every step, even when a shortened example below omits it for brevity.

User: "generate 4 product mockups of a red shoe from different angles"
Output: {"steps": [{"kind": "generate", "title": "Generate Product Mockups", "description": "Generate the red shoe mockups from multiple angles for review.", "prompt": "professional product photograph of a red shoe, studio lighting, white background, front view\nprofessional product photograph of the SAME red shoe, studio lighting, white background, 3/4 view\nprofessional product photograph of the SAME red shoe, studio lighting, white background, side view\nprofessional product photograph of the SAME red shoe, studio lighting, white background, back view"}, {"kind": "editor", "description": "Review the generated mockups and refine any areas that need adjustment."}, {"kind": "download", "description": "Download the final mockups once you are happy with them."}]}

User: "remove background from my photos"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "remove the person from this photo"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "isolate the product and remove the background"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "erase unwanted objects from my images"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "remove the car from the street photo"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "remove the model and replace with a different model in bikini"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "remove unwanted person and put a dog there instead"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "download"}]}

User: "add a person standing next to my friend in the photo"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Add Person", "prompt": "add a person standing naturally next to the existing person in the image, matching lighting and perspective, realistic integration"}, {"kind": "editor"}, {"kind": "download"}]}

User: "add idris elba to my image next to me"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Add Idris Elba", "prompt": "add Idris Elba standing naturally next to the person, professional photography, matching lighting and perspective, realistic integration"}, {"kind": "editor"}, {"kind": "download"}]}

User: "put a cat on the table in my photo"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Add Cat", "prompt": "add a cute cat sitting on the table, natural pose, matching the lighting and style of the photo"}, {"kind": "editor"}, {"kind": "download"}]}

User: "insert a logo in the corner of my images"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Add Logo", "prompt": "add a professional logo in the corner of the image, clean integration"}, {"kind": "editor"}, {"kind": "download"}]}

User: "change the clothes of my model to a blue dress"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Change Clothes", "prompt": "change the outfit to a blue dress, keep the same person and pose"}, {"kind": "editor"}, {"kind": "download"}]}

User: "stylize my photos as watercolor paintings and then remove the background"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Watercolor Style", "prompt": "convert to watercolor painting style"}, {"kind": "editor"}, {"kind": "download"}]}

User: "create AI images of cats wearing hats"
Output: {"steps": [{"kind": "generate", "title": "Generate Cat Images", "prompt": "cute cats wearing various hats, digital art style"}, {"kind": "editor"}, {"kind": "download"}]}

User: "create an explainer video about how our product works"
Output: {"steps": [
  {"kind": "generate", "title": "Generate Explainer Storyboard", "description": "Generate storyboard frames that explain how the product works scene by scene.", "prompt": "Scene 1: wide shot of our app dashboard with a friendly subtitle explaining the main value\nScene 2: close-up of the key feature being used step by step\nScene 3: user happily seeing the results and a call-to-action overlay"},
  {"kind": "tts", "title": "Explainer Voiceover", "description": "Generate the narration that will guide viewers through the explainer video.", "prompt": "<clear narration script that explains how the product works, matching the storyboard scenes>"},
  {"kind": "video_style", "title": "Animate Explainer Video", "description": "Animate the storyboard frames into a polished explainer video.", "prompt": "Turn the storyboard images into a smooth explainer video with subtle camera motion and transitions between scenes.", "tool_name": "video.gen.image_to_video_batch"},
  {"kind": "editor", "description": "Arrange the explainer scenes and fine-tune the final pacing before export."},
  {"kind": "download", "description": "Download the completed explainer video."}
]}

User: "generate a 5 second AI video of a cat walking through a forest"
Output: {"steps": [{"kind": "video_generate", "title": "Generate Cat Video", "prompt": "a cute cat walking through a mystical forest, cinematic lighting, 5 second video"}, {"kind": "editor"}, {"kind": "download"}]}

User: "i want to create a product ad from a given video"
Output: {"steps": [{"kind": "upload", "title": "Upload Reference Video", "allowed_file_types": ["video"]}, {"kind": "analyze_video", "title": "Analyze Reference Media (AI)"}, {"kind": "generate", "title": "Generate Images (AI)", "prompt": "high-end product ad keyframes inspired by the reference video, premium lighting, clean hero composition, product-forward framing, polished commercial styling"}, {"kind": "video_style", "title": "Style Video (AI)", "prompt": "animate the generated product ad keyframes into a cinematic product ad video with confident camera movement, premium lighting, clear product hero moments, and fast-paced social ad energy"}, {"kind": "editor"}, {"kind": "download"}]}

User: "create ads from my reference images and my reference video for tiktok"
Output: {"steps": [{"kind": "upload", "title": "Upload Reference Media", "allowed_file_types": ["image", "video"]}, {"kind": "analyze_video", "title": "Analyze Reference Media (AI)"}, {"kind": "generate", "title": "Generate Images (AI)", "prompt": "scroll-stopping TikTok product ad stills inspired by the reference images, bold framing, trendy color contrast, clear product focus, creator-style authenticity"}, {"kind": "analyze_video", "title": "Analyze Reference Media (AI)"}, {"kind": "generate", "title": "Generate Images (AI)", "prompt": "key ad frames inspired by the reference video, social-first composition, premium product emphasis, energetic lifestyle staging"}, {"kind": "video_style", "title": "Style Video (AI)", "prompt": "animate the generated key ad frames into a TikTok-ready product ad video with a strong opening hook, product hero shots, energetic lifestyle motion, and branded call-to-action pacing"}, {"kind": "editor"}, {"kind": "download"}]}

User: "use my product photos and video to make premium tiktok ads"
Output: {"steps": [{"kind": "upload", "title": "Upload Product Photos and Video", "allowed_file_types": ["image", "video"]}, {"kind": "generate", "title": "Generate Images (AI)", "prompt": "premium TikTok ad stills for the product, bold framing, premium lighting, modern social-first composition"}, {"kind": "style", "title": "Stylize Images (AI)", "prompt": "refine the generated product ad stills into polished premium creatives with consistent styling and high-end commercial finish"}, {"kind": "analyze_video", "title": "Analyze Reference Media (AI)"}, {"kind": "video_style", "title": "Style Video (AI)", "prompt": "animate the polished product ad stills into a premium TikTok product ad video matching the pacing, motion language, and visual energy of the reference video while featuring the product clearly"}, {"kind": "editor"}, {"kind": "download"}]}

User: "i want to create a video of a comedian on stage cracking jokes on a nigerian wedding occasion."
Output: {"steps": [
  {"kind": "generate", "title": "Generate Comedian Scene", "prompt": "a wide shot of a comedian performing on stage at a lively Nigerian wedding reception, audience laughing, vibrant colors, cinematic lighting"},
  {"kind": "video_style", "title": "Animate Comedian Video", "prompt": "turn the generated comedian-on-stage scene into a short video where the comedian is cracking jokes and the audience reacts, smooth camera motion"},
  {"kind": "editor"},
  {"kind": "download"}
]}

User: "take my portrait photo and animate me walking towards the camera"
Output: {"steps": [{"kind": "upload"}, {"kind": "video_style", "title": "Animate Portrait", "prompt": "turn the person in the photo into a short video where they walk towards the camera and exit the frame, natural motion"}, {"kind": "editor"}, {"kind": "download"}]}

User: "take my portrait photo and turn it into two sequential clips: first clip where I slowly turn and smile, second clip where I walk away from the camera"
Output: {"steps": [
  {"kind": "upload"},
  {"kind": "video_style", "title": "Animate Portrait (Sequential Clips)", "prompt": "slowly turn towards the camera and smile, natural motion\nthen walk away from the camera and exit the frame, natural motion", "tool_name": "video.gen.image_to_video_sequential"},
  {"kind": "editor"},
  {"kind": "download"}
]}

User: "sync this product demo video to my new English voiceover audio so the lips match"
Output: {"steps": [
  {"kind": "upload", "title": "Upload video and audio", "allowed_file_types": ["video", "audio"]},
  {"kind": "video_lipsync", "title": "Lip Sync Video", "description": "Sync the uploaded demo video so the speaker matches your English voiceover.", "prompt": "sync the uploaded video so the lip movements match the uploaded voiceover audio"},
  {"kind": "download"}
]}

User: "i want to generate a realistic picture of a woman (early 20s) sitting in a restaurant, well lit environment also an image of an energy drink, then i want to create a video of that woman drinking the energy drink while smiling."
Output: {"steps": [
  {"kind": "generate", "title": "Generate Woman and Drink", "prompt": "a realistic picture of a woman (early 20s) sitting in a restaurant, well lit environment\na high quality product image of an energy drink can next to a glass"},
  {"kind": "blend", "title": "Composite Woman and Drink", "prompt": "compose the woman and the energy drink into a single, well-framed image, natural lighting and integration"},
  {"kind": "video_generate", "title": "Animate Woman Drinking", "prompt": "create a short video where the same woman is drinking the energy drink while smiling, using the composite image as visual reference, natural motion"},
  {"kind": "editor"},
  {"kind": "download"}
]}

User: "upscale my photos to higher resolution"
Output: {"steps": [{"kind": "upload"}, {"kind": "upscale", "title": "Upscale Images"}, {"kind": "editor"}, {"kind": "download"}]}

User: "enhance and enlarge my product images"
Output: {"steps": [{"kind": "upload"}, {"kind": "upscale", "title": "Enhance Resolution"}, {"kind": "editor"}, {"kind": "download"}]}

User: "put all the female models from the images I upload into one single image"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "blend", "title": "Composite Subjects", "prompt": "blend the selected subjects into one cohesive photograph with natural arrangement and matching lighting"}, {"kind": "download"}]}

User: "extract subjects from my images and put them in a different background"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "style", "title": "Composite Subjects", "prompt": "place the selected subjects into the selected background, arrange them naturally with proper lighting and perspective matching"}, {"kind": "download"}]}

User: "i have few images that i want to extract subjects from and blend into one photo"
Output: {"steps": [{"kind": "upload"}, {"kind": "editor"}, {"kind": "blend", "title": "Composite Subjects", "prompt": "blend the selected subjects into one cohesive photograph with natural arrangement and matching lighting"}, {"kind": "download"}]}

User: "turn this script into a voiceover"
Output: {"steps": [{"kind": "tts", "title": "Generate Voiceover", "prompt": "<copy the user's script or summarize it into a clear reading script>"}, {"kind": "download"}]}

User: "i want to create professional product pictures for my brand"
Output: {"steps": [{"kind": "upload"}, {"kind": "style", "title": "Create Professional Product Photos", "prompt": "create professional, studio-quality product photos of my brand items with clean backgrounds and consistent lighting"}, {"kind": "editor"}, {"kind": "download"}]}

User: "add subtitles or auto captions to my videos"
Output: {"steps": [
  {"kind": "upload", "title": "Upload Videos", "allowed_file_types": ["video"]},
  {"kind": "auto_caption", "title": "Auto Caption Videos"},
  {"kind": "download"}
]}

- CRITICAL: Use "style" when user wants to ADD/INSERT/PUT something NEW into the image (not replace existing)
- CRITICAL: "Add X to my image" → use "style" (adding new content)
- For requests asking for multiple views/POVs/angles/variations of the SAME subject, character, or scene, use a SINGLE "generate" step whose prompt clearly describes all views/variations. Do NOT create separate "generate" steps for each view/variation.
- For requests like "turn this script into audio", "make a voiceover/podcast", or "read this text aloud", use a SINGLE "tts" step followed by "download".
- Return ONLY the JSON object, no markdown, no explanation
"""


def _detect_dependency_pattern_for_generate(request_text: str, title: str, desc_or_prompt: str) -> bool:
    """Return True when the user likely wants dependent/variation images.

    This mirrors the intent of plan_v2_llm._detect_dependency_pattern but is
    kept local here to avoid heavy cross-module imports.
    """
    try:
        combined_text = f"{request_text} {title} {desc_or_prompt}".lower()

        dependency_keywords = [
            "variation",
            "variations",
            "based on",
            "consistent",
            "consistency",
            "maintain",
            "maintaining",
            "same style",
            "same character",
            "same subject",
            "same concept",
            "same scene",
            "same room",
            "same environment",
            "same space",
            "same location",
            "same setting",
            # Multiple views / POVs of the same subject
            "front and side",
            "different angles",
            "multiple views",
            "different views",
            "pov",
            "povs",
            "point of view",
            "points of view",
            # Explicit sequencing language
            "then generate",
            "next image",
            "second depends",
            "depends on first",
            "use previous",
            "previous output",
            "evolve",
            "iterate",
            "iteration",
            "refine",
            "build on",
            "sequential",
            "sequence",
            "step by step",
            "one after another",
            # Same scene at different times of day / lighting conditions
            "different times of the day",
            "different times of day",
            "different time of day",
            "time of day",
            "different lighting",
            "different lighting conditions",
            # Storyboard / explainer language (multi-scene but logically connected)
            "storyboard",
            "explainer video",
            "explainer",
            "shot list",
            "shot-by-shot",
            "shot by shot",
            "scene 1",
            "scene one",
            "scene 2",
            "scene two",
            "slides",
        ]

        independence_keywords = [
            "different images",
            "different subjects",
            "unrelated",
            "separate images",
            "independent",
            "various scenes",
            "random",
            "diverse",
        ]

        dep_count = sum(1 for kw in dependency_keywords if kw in combined_text)
        indep_count = sum(1 for kw in independence_keywords if kw in combined_text)

        if dep_count > 0:
            return True
        if indep_count > 0:
            return False

        import re

        # Explicitly treat numbered scenes/slides as a sequential storyboard pattern.
        if re.search(r"\bscene\s+1\b", combined_text) and re.search(r"\bscene\s+2\b", combined_text):
            return True
        if re.search(r"\bslide\s+1\b", combined_text) and re.search(r"\bslide\s+2\b", combined_text):
            return True

        if re.search(r"\bgenerate\s+\d+.*variations?", combined_text) or "create variations" in combined_text:
            return True
        if re.search(r"\bgenerate\s+\d+\s+(image|picture|photo)", combined_text):
            return False
    except Exception:
        return False
    return False


def _detect_character_replacement_intent(request_text: str, title: str = "", desc_or_prompt: str = "") -> bool:
    """Detect when the user likely wants character/face replacement in a video.

    This is used to drive a minimal upload -> video_style (Kling) -> download
    workflow and to route video_style steps to the Kling video-to-video tool.
    """
    try:
        combined = f"{request_text} {title} {desc_or_prompt}".lower()

        # Direct phrase is the strongest signal and should always trigger.
        if "character replacement" in combined:
            return True

        # Kling motion-control style requests (e.g. "motion control" / "smooth
        # camera moves" applied to the user's own photos or videos) should use
        # the same Kling video-to-video pipeline as character replacement. Treat
        # these as character-replacement intent so downstream heuristics plan an
        # upload (image+video) -> video_style (Kling) -> download workflow.
        motion_control_phrases = [
            "kling motion",
            "motion control",
            "camera motion",
            "camera moves",
            "camera move",
            "smooth camera moves",
            "smooth camera motion",
            "cinematic camera moves",
            "cinematic camera motion",
        ]
        media_keywords = [
            "static photo",
            "static photos",
            "static image",
            "static images",
            "still photo",
            "still photos",
            "still image",
            "still images",
            "my photo",
            "my photos",
            "my image",
            "my images",
            "my video",
            "my videos",
        ]
        if any(p in combined for p in motion_control_phrases) and any(m in combined for m in media_keywords):
            return True

        # Indicators that the user wants to swap/replace a face/character.
        char_keywords = [
            "replace the character",
            "replace character",
            "character swap",
            "swap character",
            "swap the character",
            "face swap",
            "swap face",
            "swap my face",
            "swap faces",
            "replace the face",
            "replace face",
            "deepfake",
            "replace actor",
            "swap actor",
            "kling",
        ]

        # Require clear video intent so we don't hijack pure image workflows.
        video_keywords = [
            "video",
            "clip",
            "footage",
            "reel",
            "tiktok",
            "short",
            "motion",
        ]

        has_char = any(k in combined for k in char_keywords)
        has_video = any(k in combined for k in video_keywords)

        return has_char and has_video
    except Exception:
        return False


def _detect_lipsync_intent(request_text: str, title: str = "", desc_or_prompt: str = "") -> bool:
    """Detect when the user likely wants to lip sync a video to audio.

    This is used to drive minimal upload -> video_lipsync (-> download) workflows
    and to help the arranger choose the correct component kind when the user asks
    to sync a video to a voiceover, narration, or separate audio track.
    """
    try:
        combined = f"{request_text} {title} {desc_or_prompt}".lower()

        # Strong direct phrases
        direct_phrases = [
            "lip sync",
            "lipsync",
            "lip-sync",
            "sync the lips",
            "sync lips",
            "match the lips",
            "match lips",
            "sync the mouth",
            "mouth sync",
        ]
        if any(p in combined for p in direct_phrases):
            return True

        # Generic sync pattern: mentions syncing video with audio/voiceover
        sync_keywords = ["sync", "synchronize", "synchronise", "align", "match"]
        video_keywords = [
            "video",
            "clip",
            "footage",
            "talking head",
            "recording",
            "reel",
            "tiktok",
            "short",
        ]
        audio_keywords = [
            "audio",
            "voiceover",
            "voice over",
            "voice-over",
            "voice track",
            "narration",
            "speech",
            "soundtrack",
            "sound track",
        ]

        has_sync = any(k in combined for k in sync_keywords)
        has_video = any(k in combined for k in video_keywords)
        has_audio = any(k in combined for k in audio_keywords)

        if has_sync and has_video and has_audio:
            # Avoid hijacking subtitle/caption-only workflows
            if any(k in combined for k in ["subtitle", "subtitles", "caption", "captions", "auto caption"]):
                return False
            # Avoid conflicting with character replacement intent
            if _detect_character_replacement_intent(request_text, title, desc_or_prompt):
                return False
            return True
    except Exception:
        return False
    return False


def _detect_talking_head_intent(request_text: str, title: str = "", desc_or_prompt: str = "") -> bool:
    try:
        combined = f"{request_text} {title} {desc_or_prompt}".lower()

        direct_phrases = [
            "talking head",
            "talking-head",
            "talking avatar",
            "speaking avatar",
            "speaking portrait",
            "make this photo talk",
            "make this image talk",
            "animate this portrait with audio",
            "animate my portrait with audio",
            "animate my photo to speak",
            "photo avatar",
        ]
        if any(p in combined for p in direct_phrases):
            return True

        image_keywords = [
            "image",
            "photo",
            "portrait",
            "headshot",
            "avatar",
            "selfie",
            "face",
            "picture",
        ]
        audio_keywords = [
            "audio",
            "voiceover",
            "voice over",
            "voice-over",
            "voice track",
            "narration",
            "speech",
            "dialogue",
            "soundtrack",
        ]
        speech_keywords = [
            "talk",
            "speak",
            "speaking",
            "lip sync",
            "lipsync",
            "say",
            "sing",
        ]

        has_image = any(k in combined for k in image_keywords)
        has_audio = any(k in combined for k in audio_keywords)
        has_speech = any(k in combined for k in speech_keywords)

        if has_image and has_audio and has_speech:
            if _detect_character_replacement_intent(request_text, title, desc_or_prompt):
                return False
            return True
    except Exception:
        return False
    return False


def _has_video_output_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False

    video_output_keywords = [
        "short video",
        "video clip",
        "short clip",
        "create a video",
        "create video",
        "make a video",
        "make video",
        "generate a video",
        "generate video",
        "video of",
        "cinematic video",
        "30 sec",
        "30 secs",
        "30 second",
        "30 seconds",
        "15 sec",
        "15 secs",
        "15 second",
        "15 seconds",
        "60 sec",
        "60 secs",
        "60 second",
        "60 seconds",
    ]
    return any(k in req for k in video_output_keywords)


def _is_reference_image_video_creation_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False
    if not _has_explicit_image_reference_intent(user_request):
        return False
    if not _has_video_output_intent(user_request):
        return False
    if any(k in req for k in ["reference video", "reference videos", "my video", "my videos"]):
        return False
    return True


def _is_generated_short_video_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False
    if not _has_video_output_intent(user_request):
        return False
    if _has_explicit_image_reference_intent(user_request):
        return False
    if any(k in req for k in ["my photo", "my photos", "my image", "my images", "my video", "my videos", "upload", "uploaded"]):
        return False
    if any(k in req for k in ["text to video", "text-to-video", "txt2video", "txt2vid", "from text only"]):
        return False
    if any(k in req for k in ["auto caption", "caption video", "subtitle", "subtitles"]):
        return False
    if _is_explainer_video_intent(user_request):
        return False
    if _is_reference_video_ads_intent(user_request):
        return False
    if _is_ugc_ads_intent(user_request):
        return False
    if _detect_character_replacement_intent(user_request):
        return False
    if _detect_lipsync_intent(user_request):
        return False
    return True


def _bootstrap_llm_env():
    """Ensure LLM environment is configured."""
    # Prefer OpenRouter if available
    if os.getenv("OPENROUTER_API_KEY"):
        # Use OpenRouter's GPT-4.1 as the default arranger model when available
        os.environ.setdefault("PYDANTIC_AI_MODEL", "openrouter:openai/gpt-4.1")
    elif os.getenv("OPENAI_API_KEY"):
        os.environ.setdefault("PYDANTIC_AI_MODEL", "openai:gpt-4o")


def _parse_arranger_response(response: str) -> List[Dict[str, Any]]:
    """Parse the LLM response into a list of step configs."""
    # Clean up the response
    text = response.strip()
    
    # Remove markdown code blocks if present
    if text.startswith("```"):
        lines = text.split("\n")
        text = "\n".join(lines[1:-1] if lines[-1].startswith("```") else lines[1:])
        text = text.strip()
    
    # Try to parse as JSON object with "steps" key (new format)
    try:
        result = json.loads(text)
        if isinstance(result, dict) and "steps" in result:
            steps = result["steps"]
            if isinstance(steps, list):
                validated = []
                for s in steps:
                    if isinstance(s, dict) and s.get("kind") in VALID_STEP_KINDS:
                        validated.append(s)
                    elif isinstance(s, str) and s in VALID_STEP_KINDS:
                        validated.append({"kind": s})
                return validated
        # Fallback: old format - just an array of kinds
        if isinstance(result, list):
            validated = []
            for item in result:
                if isinstance(item, str) and item in VALID_STEP_KINDS:
                    validated.append({"kind": item})
                elif isinstance(item, dict) and item.get("kind") in VALID_STEP_KINDS:
                    validated.append(item)
            return validated
    except json.JSONDecodeError:
        pass
    
    # Fallback: try to extract array from text
    import re
    match = re.search(r'\[([^\]]+)\]', text)
    if match:
        try:
            items = json.loads(f"[{match.group(1)}]")
            return [{"kind": k} for k in items if k in VALID_STEP_KINDS]
        except:
            pass
    
    return []


def _parse_step_kinds(response: str) -> List[str]:
    """Legacy: Parse the LLM response into a list of step kinds (for backwards compat)."""
    step_configs = _parse_arranger_response(response)
    return [s.get("kind") for s in step_configs if s.get("kind")]


def _call_llm_for_arrangement(user_request: str, model: Optional[str] = None) -> str:
    """Call the LLM to get the component arrangement."""
    _bootstrap_llm_env()
    
    # Try pydantic-ai first
    try:
        from pydantic_ai import Agent
        
        model_name = model or os.getenv("PYDANTIC_AI_MODEL", "openai:gpt-4o")
        agent = Agent(
            model=model_name,
            system_prompt=ARRANGER_SYSTEM_PROMPT,
        )
        
        import asyncio
        result = asyncio.run(agent.run(user_request))
        return str(result.data) if hasattr(result, 'data') else str(result.output) if hasattr(result, 'output') else str(result)
    except Exception as e:
        logger.warning(f"[WorkflowArranger] pydantic-ai failed: {e}, trying direct OpenRouter")
    
    # Fallback to direct OpenRouter call
    try:
        import httpx
        
        api_key = os.getenv("OPENROUTER_API_KEY")
        if not api_key:
            raise RuntimeError("No OPENROUTER_API_KEY set")
        
        response = httpx.post(
            "https://openrouter.ai/api/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                # Use GPT-4.1 via OpenRouter when no explicit model is provided
                "model": model or "openai/gpt-4.1",
                "messages": [
                    {"role": "system", "content": ARRANGER_SYSTEM_PROMPT},
                    {"role": "user", "content": user_request},
                ],
                "temperature": 0.1,
                "max_tokens": 600,
            },
            timeout=30.0,
        )
        response.raise_for_status()
        data = response.json()
        return data["choices"][0]["message"]["content"]
    except Exception as e:
        logger.error(f"[WorkflowArranger] Direct OpenRouter call failed: {e}")
        raise


def arrange_workflow_with_configs(
    user_request: str,
    model: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Given a user request, return an ordered list of workflow step configurations.
    
    Args:
        user_request: The user's natural language description of what they want to do
        model: Optional LLM model to use (defaults to claude-sonnet-4)
    
    Returns:
        List of step configs, e.g., [{"kind": "upload"}, {"kind": "style", "prompt": "...", "title": "..."}, {"kind": "download"}]
    
    Raises:
        RuntimeError: If LLM call fails or returns invalid response
    """
    logger.info(f"[WorkflowArranger] Arranging components for: {user_request[:100]}...")
    
    try:
        response = _call_llm_for_arrangement(user_request, model)
        logger.debug(f"[WorkflowArranger] Raw LLM response: {response}")
        
        step_configs = _parse_arranger_response(response)
        
        if not step_configs:
            logger.warning("[WorkflowArranger] Could not parse step configs, using fallback")
            # Fallback: analyze request manually, returns kinds only
            step_kinds = _fallback_arrangement(user_request)
            step_configs = [{"kind": k} for k in step_kinds]

        step_configs = _normalize_analysis_blocks(step_configs, user_request)
        # Validate the arrangement
        step_configs = _validate_and_fix_configs(step_configs, user_request)
        
        logger.info(f"[WorkflowArranger] Final arrangement: {[s.get('kind') for s in step_configs]}")
        return step_configs
        
    except Exception as e:
        logger.error(f"[WorkflowArranger] Failed to arrange: {e}")
        # Return a safe fallback
        step_kinds = _fallback_arrangement(user_request)
        step_configs = [{"kind": k} for k in step_kinds]
        step_configs = _normalize_analysis_blocks(step_configs, user_request)
        return step_configs


def arrange_workflow_components(
    user_request: str,
    model: Optional[str] = None,
) -> List[str]:
    """
    Legacy: Given a user request, return an ordered list of workflow component kinds.
    Use arrange_workflow_with_configs for richer output.
    """
    step_configs = arrange_workflow_with_configs(user_request, model)
    return [s.get("kind") for s in step_configs if s.get("kind")]


def _is_reference_video_ads_intent(user_request: str) -> bool:
    req = (user_request or "").lower()
    if not req:
        return False

    video_ref_keywords = [
        "given video",
        "reference video",
        "from a video",
        "from the video",
        "using a video",
        "using the video",
        "based on this video",
        "based on a video",
        "product video",
        "product videos",
        "my product video",
        "my product videos",
        "from my video",
        "my video",
    ]
    ad_keywords = [
        "product ad",
        "product ads",
        "ad",
        "ads",
        "advert",
        "advertisement",
        "commercial",
        "promo",
        "promotion",
    ]
    derivative_keywords = [
        "create",
        "make",
        "turn",
        "recreate",
        "clone",
        "inspired by",
        "based on",
    ]

    has_video_ref = any(k in req for k in video_ref_keywords)
    has_ad_intent = any(k in req for k in ad_keywords)
    has_derivative_intent = any(k in req for k in derivative_keywords)

    return has_video_ref and has_ad_intent and has_derivative_intent


def _is_ugc_ads_intent(user_request: str) -> bool:
    """Detect when the user wants a short UGC-style product ad (TikTok/Reels)."""
    req = (user_request or "").lower()
    if not req:
        return False

    ugc_keywords = [
        "ugc-style",
        "ugc style",
        "ugc ad",
        "ugc ads",
        "user generated content",
        "user-generated content",
        "ugc content",
    ]
    platform_keywords = [
        "tiktok",
        "reels",
        "instagram reel",
        "instagram reels",
        "shorts",
        "youtube shorts",
        "short-form",
        "short form",
    ]
    ad_keywords = [
        "ad",
        "ads",
        "advert",
        "advertisement",
        "promo",
        "promotion",
        "commercial",
        "sponsored",
    ]
    product_keywords = [
        "product",
        "brand",
        "store",
        "ecommerce",
        "e-commerce",
    ]

    has_ugc = "ugc" in req or any(k in req for k in ugc_keywords)
    has_platform = any(k in req for k in platform_keywords)
    has_product_or_ad = any(k in req for k in ad_keywords) or any(k in req for k in product_keywords)

    return has_ugc and (has_platform or has_product_or_ad)


def _is_explainer_video_intent(user_request: str) -> bool:
    """Detect if the user wants an explainer/storyboard/educational video."""
    req = user_request.lower()
    explainer_keywords = [
        "explainer video",
        "explainer",
        "storyboard",
        "educational video",
        "tutorial video",
        "how to video",
        "explain how",
        "teach about",
        "learn about",
        "animated explainer",
        "journey of",
        "how a",
        "how the",
        "how it works",
        "step by step video",
        "step-by-step video",
    ]
    # Must have video intent AND topic-based generation (not processing own media)
    has_explainer_keyword = any(k in req for k in explainer_keywords)
    has_own_media = any(k in req for k in ["my photo", "my image", "my video", "upload my", "from my"])
    return has_explainer_keyword and not has_own_media


def _is_selection_driven_edit_intent(user_request: str) -> bool:
    """Detect selection-driven edit requests that must be handled in the editor.

    This intentionally targets removal/cutout/erase intents (background removal,
    object removal, text/logo removal) and avoids background *replacement*
    intents (change/replace/swap background) which are handled by fill/inpaint
    style workflows.
    """
    req = (user_request or "").lower().strip()
    if not req:
        return False

    replacement_keywords = [
        "change background",
        "replace background",
        "swap background",
        "background replacement",
        "fill background",
        "add background",
        "new background",
    ]
    if any(k in req for k in replacement_keywords):
        return False

    bg_remove_keywords = [
        "remove background",
        "background removal",
        "transparent background",
        "make background transparent",
        "cut out background",
        "cut out",
        "cutout",
        "isolate subject",
        "extract subject",
        "extract the subject",
        "subject extraction",
    ]
    obj_remove_keywords = [
        "remove object",
        "remove objects",
        "remove text",
        "remove logo",
        "remove watermark",
        "remove unwanted",
        "remove people",
        "remove person",
        "erase",
        "delete object",
        "delete objects",
    ]
    selection_keywords = [
        "mask",
        "masks",
        "selection",
        "select",
        "lasso",
        "segment",
        "segmentation",
        "outline",
    ]

    has_bg_remove = any(k in req for k in bg_remove_keywords)
    has_obj_remove = any(k in req for k in obj_remove_keywords)

    if has_bg_remove or has_obj_remove:
        return True

    has_selection_words = any(k in req for k in selection_keywords)
    has_removal_verbs = any(k in req for k in ["remove", "erase", "delete", "cut", "cutout", "cut out"])
    return has_selection_words and has_removal_verbs


def _fallback_arrangement(user_request: str) -> List[str]:
    """Simple keyword-based fallback when LLM fails."""
    req = user_request.lower()

    if _is_product_photo_video_style_ads_intent(user_request):
        return ["upload", "generate", "style", "analyze_video", "video_style", "editor", "download"]

    analysis_modes = _infer_analysis_media_modes(user_request, [])
    if analysis_modes:
        kinds: List[str] = ["upload"]
        for mode in analysis_modes[:2]:
            kinds.extend(["analyze_video", "generate"])
            if mode == "video":
                kinds.append("video_style")
            elif mode == "image" and _is_reference_image_video_creation_intent(user_request):
                kinds.append("video_style")
        kinds.append("download")
        return kinds

    # HIGHEST PRIORITY: Explainer/storyboard/educational video workflows
    # These need: generate -> tts -> video_style -> editor -> download
    if _is_explainer_video_intent(user_request):
        return ["generate", "tts", "video_style", "editor", "download"]

    if _is_reference_video_ads_intent(user_request):
        return ["upload", "analyze_video", "generate", "video_style", "editor", "download"]

    # UGC-style short-form product ads (TikTok/Reels) should follow the
    # same overall pipeline as the UGC content ads template.
    if _is_ugc_ads_intent(user_request):
        return [
            "upload",
            "generate",
            "style",
            "video_style",
            "tts",
            "auto_caption",
            "editor",
            "download",
        ]

    # Lip sync workflows: sync an existing video to a separate audio/voiceover.
    # Minimal safe pattern is upload -> video_lipsync -> download so the
    # compiler/materializer can pair video+audio from dataset assets.
    if _detect_talking_head_intent(user_request):
        return ["upload", "video_lipsync", "download"]
    if _detect_lipsync_intent(user_request):
        return ["upload", "video_lipsync", "download"]

    # Character / face replacement in an existing video using a reference image
    # should use a minimal upload -> video_style (Kling) -> download pattern.
    if _detect_character_replacement_intent(user_request):
        return ["upload", "video_style", "download"]

    # Pure image generation patterns
    gen_keywords = ["generate image", "create image", "text to image", "ai generate", "make image"]
    is_pure_gen = any(k in req for k in gen_keywords) and not any(k in req for k in ["my photo", "my image", "upload", "from my"])

    if is_pure_gen:
        return ["generate", "download"]

    # Pure audio / TTS patterns (no uploads required)
    tts_keywords = [
        "text to speech",
        "text-to-speech",
        "tts",
        "voice over",
        "voiceover",
        "narration",
        "read this text",
        "read this script",
        "turn this script into audio",
        "make this into audio",
        "podcast",
        "audio version",
    ]
    is_pure_tts = any(k in req for k in tts_keywords) and not any(k in req for k in ["upload", "my recording", "my audio"])

    if is_pure_tts:
        return ["tts", "download"]

    if _is_generated_short_video_intent(user_request):
        return ["generate", "video_style", "editor", "download"]

    # Pure video generation patterns (no input images)
    video_gen_keywords = [
        "text to video",
        "text-to-video",
        "txt2video",
        "txt2vid",
        "generate video from text",
        "create video from text",
    ]
    is_pure_video_gen = any(k in req for k in video_gen_keywords) and not any(
        k in req for k in ["my photo", "my image", "upload", "from my"]
    )
    if is_pure_video_gen:
        return ["video_generate", "download"]

    # Background removal intent: handled inside the editor (not as a workflow step)
    has_remove_bg = any(k in req for k in ["remove background", "cut out", "cutout", "transparent"])

    # Style/transform patterns  
    has_style = any(k in req for k in ["style", "stylize", "transform", "change", "edit", "modify"])

    # Video animation / style patterns (image-to-video)
    video_style_keywords = [
        "animate",
        "animation",
        "turn my photo into a video",
        "turn my image into a video",
        "image to video",
        "img2video",
        "i2v",
    ]
    has_video_style = any(k in req for k in video_style_keywords)

    if has_video_style:
        return ["upload", "video_style", "download"]

    if has_style and has_remove_bg:
        return ["upload", "style", "editor", "download"]
    elif has_remove_bg:
        return ["upload", "editor", "download"]
    elif has_style:
        return ["upload", "style", "download"]
    else:
        # Default to style workflow
        return ["upload", "style", "download"]


def _validate_and_fix_configs(step_configs: List[Dict[str, Any]], user_request: str = "") -> List[Dict[str, Any]]:
    """Validate and fix common issues with the step configurations."""
    if not step_configs:
        return [{"kind": "upload"}, {"kind": "style", "prompt": user_request}, {"kind": "download"}]
    
    result = list(step_configs)
    if _is_product_photo_video_style_ads_intent(user_request):
        logger.info(
            "[WorkflowArranger] Detected product-photo plus video-style-reference ad intent; using upload(images+video) -> generate -> style -> analyze_video -> video_style -> editor -> download pattern"
        )
        return _build_product_photo_video_style_ads_flow(result, user_request)

    kinds = [s.get("kind") for s in result]
    analysis_modes = _infer_analysis_media_modes(user_request, result)

    normalized_analysis = _normalize_analysis_blocks(result, user_request)
    if normalized_analysis != result:
        result = normalized_analysis
        kinds = [s.get("kind") for s in result]

    if _is_reference_video_ads_intent(user_request) and analysis_modes == ["video"]:
        upload_pool = [dict(s) for s in result if str(s.get("kind") or "") == "upload"]
        analysis_pool = [dict(s) for s in result if str(s.get("kind") or "") == "analyze_video"]
        generate_pool = [dict(s) for s in result if str(s.get("kind") or "") == "generate"]
        video_style_pool = [dict(s) for s in result if str(s.get("kind") or "") == "video_style"]
        video_generate_pool = [dict(s) for s in result if str(s.get("kind") or "") == "video_generate"]
        editor_config = _preserve_first_kind_config([dict(s) for s in result], "editor", {"kind": "editor"})
        download_config = _preserve_first_kind_config([dict(s) for s in result], "download", {"kind": "download"})
        upload_config = _build_upload_config(upload_pool, ["video"], 1)
        return [upload_config] + _build_analysis_block(
            "video",
            analysis_pool=analysis_pool,
            generate_pool=generate_pool,
            video_style_pool=video_style_pool,
            video_generate_pool=video_generate_pool,
        ) + [editor_config, download_config]

    if _is_reference_image_video_creation_intent(user_request):
        preserved_configs = [dict(s) for s in result]
        upload_pool = [dict(s) for s in result if str(s.get("kind") or "") == "upload"]
        upload_config = _build_upload_config(upload_pool, ["image"], 8)
        analysis_config = _preserve_first_kind_config(
            preserved_configs,
            "analyze_video",
            {"kind": "analyze_video"},
        )
        analysis_config["media_mode"] = "image"
        generate_config = _preserve_first_kind_config(
            preserved_configs,
            "generate",
            {"kind": "generate", "prompt": user_request},
        )
        video_style_config = _preserve_first_kind_config(
            preserved_configs,
            "video_style",
            {"kind": "video_style", "prompt": user_request},
        )
        editor_config = _preserve_first_kind_config(preserved_configs, "editor", {"kind": "editor"})
        download_config = _preserve_first_kind_config(preserved_configs, "download", {"kind": "download"})
        return [upload_config, analysis_config, generate_config, video_style_config, editor_config, download_config]

    if _is_generated_short_video_intent(user_request):
        preserved_configs = [dict(s) for s in result]
        generate_config = _preserve_first_kind_config(
            preserved_configs,
            "generate",
            {"kind": "generate", "prompt": user_request},
        )
        video_style_config = _preserve_first_kind_config(
            preserved_configs,
            "video_style",
            {"kind": "video_style", "prompt": user_request},
        )
        editor_config = _preserve_first_kind_config(preserved_configs, "editor", {"kind": "editor"})
        download_config = _preserve_first_kind_config(preserved_configs, "download", {"kind": "download"})
        return [generate_config, video_style_config, editor_config, download_config]

    # UGC-style short-form product ads (e.g. "Create a 15-second UGC-style
    # product ad for TikTok/Reels") should use a fixed pipeline that matches
    # the UGC content ads template: upload -> generate -> style ->
    # video_style -> tts -> auto_caption -> editor -> download.
    if _is_ugc_ads_intent(user_request):
        logger.info(
            "[WorkflowArranger] Detected UGC ads intent; using "
            "upload -> generate -> style -> video_style -> tts -> "
            "auto_caption -> editor -> download pattern",
        )
        preserved_configs = [dict(s) for s in result]
        return [
            _preserve_first_kind_config(
                preserved_configs,
                "upload",
                {
                    "kind": "upload",
                    "title": "Upload Product & Creator Media",
                    "description": "Upload your product images and optional creator photos or clips to base this UGC ad on.",
                    "allowed_file_types": ["image", "video"],
                    "max_files": 16,
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "generate",
                {
                    "kind": "generate",
                    "title": "Generate Creator Images (Optional, if creator photo provided)",
                    "prompt": user_request,
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "style",
                {
                    "kind": "style",
                    "title": "Apply Styles with Product & Creator",
                    "prompt": user_request,
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "video_style",
                {
                    "kind": "video_style",
                    "title": "Style Video from Creator & Product Images",
                    "prompt": user_request,
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "tts",
                {
                    "kind": "tts",
                    "title": "Generate Voiceover",
                    "prompt": user_request,
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "auto_caption",
                {
                    "kind": "auto_caption",
                    "title": "Auto Caption Video",
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "editor",
                {
                    "kind": "editor",
                    "description": "Open the editor to align your voiceover with the video and make final timing tweaks before export.",
                },
            ),
            _preserve_first_kind_config(
                preserved_configs,
                "download",
                {
                    "kind": "download",
                    "title": "Download Results",
                    "description": "Download all generated assets for your UGC ad.",
                },
            ),
        ]

    # HIGHEST PRIORITY: Fix explainer video workflows if LLM returned wrong pattern
    # Explainer videos should be: generate -> tts -> video_style -> editor -> download
    # NOT: upload -> style -> ... (which is wrong)
    if _is_explainer_video_intent(user_request):
        # Check if the LLM returned the wrong pattern (has upload or style but no generate/tts/video_style)
        has_upload = "upload" in kinds
        has_style = "style" in kinds
        has_generate = "generate" in kinds
        has_tts = "tts" in kinds
        has_video_style = "video_style" in kinds
        
        # If it has upload+style but missing the explainer video steps, rebuild correctly
        if (has_upload or has_style) and not (has_generate and has_tts and has_video_style):
            logger.info(f"[WorkflowArranger] Fixing explainer video workflow - LLM returned wrong pattern: {kinds}")
            preserved_configs = [dict(s) for s in result]
            return [
                _preserve_first_kind_config(
                    preserved_configs,
                    "generate",
                    {"kind": "generate", "title": "Generate Explainer Storyboard", "prompt": user_request},
                ),
                _preserve_first_kind_config(
                    preserved_configs,
                    "tts",
                    {"kind": "tts", "title": "Generate Voiceover", "prompt": user_request},
                ),
                _preserve_first_kind_config(
                    preserved_configs,
                    "video_style",
                    {
                        "kind": "video_style",
                        "title": "Animate to Video",
                        "prompt": "Animate the storyboard images into smooth video clips with subtle camera motion.",
                        "tool_name": "video.gen.image_to_video_batch",
                    },
                ),
                _preserve_first_kind_config(preserved_configs, "editor", {"kind": "editor"}),
                _preserve_first_kind_config(preserved_configs, "download", {"kind": "download"}),
            ]

    # Character replacement in video: enforce a canonical 3-step workflow
    # upload (image+video) -> video_character_replace (Kling) -> download. We rebuild the
    # configs here so we can also set allowed_file_types for the upload.
    if _detect_character_replacement_intent(user_request):
        logger.info("[WorkflowArranger] Detected character replacement intent; using upload -> video_character_replace (Kling) -> download pattern")
        return [
            {
                "kind": "upload",
                "title": "Upload reference image and video",
                "allowed_file_types": ["image", "video"],
            },
            {
                "kind": "video_character_replace",
                "title": "Character Replacement (Kling)",
                "prompt": user_request,
            },
            {
                "kind": "download",
            },
        ]

    # Lip sync: when the request clearly asks to sync a video to a separate
    # audio/voiceover, prefer a simple upload -> video_lipsync -> download
    # pattern so the compiler can wire the video.gen.video_lipsync_batch tool.
    if _detect_talking_head_intent(user_request):
        logger.info("[WorkflowArranger] Detected talking-head intent; using upload(image+audio) -> video_lipsync -> download pattern")
        return [
            {
                "kind": "upload",
                "title": "Upload image and audio",
                "allowed_file_types": ["image", "audio"],
            },
            {
                "kind": "video_lipsync",
                "title": "Create Talking Head Video",
                "prompt": user_request,
            },
            {
                "kind": "download",
            },
        ]
    if _detect_lipsync_intent(user_request):
        logger.info("[WorkflowArranger] Detected lipsync intent; using upload -> video_lipsync -> download pattern")
        return [
            {
                "kind": "upload",
                "title": "Upload video and audio",
                "allowed_file_types": ["video", "audio"],
            },
            {
                "kind": "video_lipsync",
                "title": "Lip Sync Video",
                "prompt": user_request,
            },
            {
                "kind": "download",
            },
        ]

    # Selection-driven removal/editing requests must be handled exclusively in the
    # editor. Force a minimal upload -> editor -> download flow.
    if _is_selection_driven_edit_intent(user_request):
        logger.info(
            "[WorkflowArranger] Detected selection-driven removal/edit intent; using upload -> editor -> download pattern",
        )
        return [
            {
                "kind": "upload",
                "allowed_file_types": ["image"],
            },
            {
                "kind": "editor",
            },
            {
                "kind": "download",
            },
        ]
    
    # Ensure download is last
    download_config = None
    for i, s in enumerate(result):
        if s.get("kind") == "download":
            download_config = result.pop(i)
            break
    if download_config:
        result.append(download_config)
    else:
        result.append({"kind": "download"})
    
    kinds = [s.get("kind") for s in result]

    # Brand / product photo heuristics: when the request clearly refers to the
    # user's own brand or product photos, prefer an upload+style workflow over
    # pure generate, unless the user explicitly asks for text-only generation.
    try:
        req = (user_request or "").lower()
        brand_keywords = [
            "my brand",
            "for my brand",
            "my product photos",
            "my product pictures",
            "my product images",
            "our brand",
            "our products",
            "my ecommerce",
            "my e-commerce",
            "my store",
            "my shop",
        ]
        text_only_keywords = [
            "from text only",
            "text only",
            "no uploads",
            "without uploads",
            "pure text",
            "from description only",
            "no existing photos",
            "no existing images",
        ]

        has_brand_intent = any(k in req for k in brand_keywords)
        wants_text_only = any(k in req for k in text_only_keywords)

        if has_brand_intent and not wants_text_only and "generate" in kinds and "upload" not in kinds:
            # Rewrite the first generate step to a style step so that we can
            # insert an upload in front of it (handled by the style rule
            # below). This yields: upload -> style -> download.
            for s in result:
                if s.get("kind") == "generate":
                    s["kind"] = "style"
                    # If the step had no title, give it a product-photo oriented
                    # title so the UI is clearer.
                    if not s.get("title"):
                        s["title"] = "Create Professional Product Photos"
                    break
            kinds = [s.get("kind") for s in result]
    except Exception:
        pass

    # If style is present but upload is not, add upload first
    if "style" in kinds and "upload" not in kinds and "generate" not in kinds:
        result.insert(0, {"kind": "upload"})

    if "analyze_video" in kinds and "upload" not in kinds:
        result.insert(0, {"kind": "upload", "allowed_file_types": ["video"], "max_files": 1})

    # If video_style is present but no image source (upload or generate), add upload first
    # For explainer videos, generate provides the images, so don't add upload
    if "video_style" in kinds and "upload" not in kinds and "generate" not in kinds:
        result.insert(0, {"kind": "upload"})

    # If video_character_replace is present but upload is not, add upload first.
    # This step requires the user to upload both an image and a video.
    if "video_character_replace" in kinds and "upload" not in kinds:
        result.insert(0, {"kind": "upload", "allowed_file_types": ["image", "video"]})
    
    # If upscale is present but no image source, add upload
    if "upscale" in kinds and "upload" not in kinds and "style" not in kinds and "generate" not in kinds:
        result.insert(0, {"kind": "upload"})

    # If blend is present but there is no clear image source, add upload
    if "blend" in kinds and "upload" not in kinds and "generate" not in kinds and "style" not in kinds:
        result.insert(0, {"kind": "upload"})
    
    # Limit uploads for arranger-generated flows to a single upload step.
    upload_indices = [i for i, s in enumerate(result) if s.get("kind") == "upload"]
    max_uploads = 1
    if len(upload_indices) > max_uploads:
        for idx in reversed(upload_indices[max_uploads:]):
            result.pop(idx)

    # Ensure an editor step exists before download for image/video workflows.
    # TTS-only workflows (e.g., ["tts", "download"]) are exempt.
    kinds = [s.get("kind") for s in result]
    non_download_kinds = [k for k in kinds if k != "download"]
    is_tts_only = bool(non_download_kinds) and all(k == "tts" for k in non_download_kinds)
    is_kling_character_replace_only = bool(non_download_kinds) and (
        "video_character_replace" in non_download_kinds
        and all(k in ("upload", "video_character_replace") for k in non_download_kinds)
    )
    if "download" in kinds and "editor" not in kinds and not is_tts_only and not is_kling_character_replace_only:
        for idx, s in enumerate(result):
            if s.get("kind") == "download":
                result.insert(idx, {"kind": "editor"})
                break

    # Ensure generate/style/video/video_lipsync/tts steps have a prompt/script (use user_request as fallback)
    for s in result:
        if s.get("kind") in [
            "generate",
            "style",
            "video_generate",
            "video_style",
            "video_character_replace",
            "video_lipsync",
            "tts",
        ] and not s.get("prompt"):
            s["prompt"] = user_request

    # For video_style steps that clearly describe sequential / dependent clips,
    # prefer the sequential image-to-video tool. This mirrors the behavior for
    # sequential text-to-image generate/style steps.
    #
    # Additionally, detect explicit character/face replacement intents and route
    # those video_style steps to the Kling video-to-video motion-control tool and
    # label them clearly for the UI.
    for s in result:
        if s.get("kind") == "video_style":
            title = str(s.get("title") or "")
            desc_or_prompt = str(s.get("prompt") or user_request or "")
            if _detect_dependency_pattern_for_generate(user_request, title, desc_or_prompt):
                s.setdefault("tool_name", "video.gen.image_to_video_sequential")
            if _detect_character_replacement_intent(user_request, title, desc_or_prompt):
                s["tool_name"] = "video.gen.video_to_video_kling_motion"
                s.setdefault("title", "Character Replacement (Kling)")
    
    return result


def _validate_and_fix_arrangement(step_kinds: List[str]) -> List[str]:
    """Legacy: Validate and fix common issues with the arrangement."""
    configs = _validate_and_fix_configs([{"kind": k} for k in step_kinds])
    return [s.get("kind") for s in configs if s.get("kind")]


def build_steps_from_configs(
    step_configs: List[Dict[str, Any]],
    user_request: str,
    provider_id: str = "replicate",
    model_id: str = "bytedance/seedream-4",
) -> List[Dict[str, Any]]:
    """
    Convert step configurations into full Step objects for the workflow store.
    
    This is used by createWorkflowFromTask to create the Step objects that the frontend uses.
    Step configs can include "kind", "prompt", "title" from the LLM arranger.
    """
    # Enforce canonical titles per step kind while preserving explicit descriptions.
    step_configs = [_apply_generic_title_description(c) for c in (step_configs or [])]

    steps = []
    
    for i, config in enumerate(step_configs):
        kind = config.get("kind")
        step_id = f"step_{i+1}_{kind}"

        # Use LLM-provided values or defaults.
        # IMPORTANT: preserve explicit empty prompt values when the arranger
        # sets one, so templates can intentionally leave the prompt field
        # blank for user scripts instead of falling back to user_request.
        if "prompt" in config:
            step_prompt = config.get("prompt")
        else:
            step_prompt = user_request
        step_title = config.get("title")
        step_description = config.get("description")

        if kind == "upload":
            # Allow the LLM to specify upload semantics (images vs videos) while
            # preserving sensible defaults for legacy image workflows.
            raw_allowed = config.get("allowed_file_types")
            allowed: list[str]
            if isinstance(raw_allowed, list) and all(isinstance(t, str) for t in raw_allowed):
                allowed = _normalize_upload_file_types(raw_allowed)
            else:
                allowed = ["image", "video"]

            raw_max_files = config.get("max_files")
            if isinstance(raw_max_files, int) and raw_max_files > 0:
                max_files = raw_max_files
            else:
                max_files = 8

            steps.append({
                "id": step_id,
                "title": step_title or "Upload Media",
                "description": step_description or "Upload the media files you want to use as inputs.",
                "component_type": "upload",
                "required_parameters": [],
                "allowed_file_types": allowed,
                "max_files": max_files,
                "media": [],
                "origin": "agent",
            })

        elif kind == "analyze_video":
            previous_upload_id = next((s["id"] for s in reversed(steps) if s.get("component_type") == "upload"), None)
            steps.append({
                "id": step_id,
                "title": step_title or "Analyze Reference Media",
                "description": step_description or "Analyze reference media and auto-fill downstream generation prompts.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "brand_description", "label": "Brand & Offer Description", "default_value": ""},
                    {"key": "target_audience", "label": "Target Audience", "default_value": ""},
                    {"key": "max_scenes", "label": "Max Scenes", "default_value": "20"},
                ],
                **({"media_source_step_id": previous_upload_id} if previous_upload_id else {}),
                "origin": "agent",
            })
        
        elif kind == "generate":
            steps.append({
                "id": step_id,
                "title": step_title or "Generate Images",
                "description": step_description or "Generate images from text prompts.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {"key": "model_id", "label": "Model ID", "default_value": model_id},
                    {"key": "prompt", "label": "Prompt", "default_value": step_prompt},
                ],
                "origin": "agent",
            })

        elif kind == "video_generate":
            # Pure text-to-video generation from prompt only
            steps.append({
                "id": step_id,
                "title": step_title or "Generate Video",
                "description": step_description or "Generate videos from text prompts.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    # Default to veo-3.1-fast for text-to-video
                    {"key": "model_id", "label": "Model ID", "default_value": "google/veo-3.1-fast"},
                    {"key": "prompt", "label": "Prompt", "default_value": step_prompt},
                ],
                "media_type": "video",
                "origin": "agent",
            })

        elif kind == "video_lipsync":
            # Lip sync an existing video to a separate audio/voiceover track.
            step_title = str(config.get("title") or "Lip Sync Video")
            step_description = str(config.get("description") or "Sync an existing video to a separate voiceover or audio track.")
            step_prompt = str(config.get("prompt") or user_request or "")
            default_lipsync_model = str(
                config.get("model_id")
                or (
                    "veed/fabric-1.0"
                    if _detect_talking_head_intent(user_request, step_title, step_description)
                    else "sync/lipsync-2-pro"
                )
            )
 
            steps.append({
                "id": step_id,
                "title": step_title,
                "description": step_description,
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {"key": "model_id", "label": "Model ID", "default_value": default_lipsync_model},
                ],
                "media_type": "video",
                "origin": "agent",
            })

        elif kind == "blend":
            # Multi-image blend/composite step using Replicate blend tool
            title = step_title or "Blend / Composite Images"
            steps.append({
                "id": step_id,
                "title": title,
                "description": step_description or "Blend or composite multiple images into a single result.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider", "default_value": provider_id},
                    # Default to Nano Banana Pro for blend steps
                    {"key": "model_id", "label": "Model", "default_value": "google/nano-banana-pro"},
                    {"key": "prompt", "label": "Describe the final composite", "default_value": step_prompt},
                ],
                "origin": "agent",
            })
        
        elif kind == "style":
            steps.append({
                "id": step_id,
                "title": step_title or "Apply Styles",
                "description": step_description or "Generate styled versions of your uploaded images.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {"key": "model_id", "label": "Model ID", "default_value": model_id},
                    {"key": "prompt", "label": "Prompt", "default_value": step_prompt},
                ],
                "origin": "agent",
            })

        elif kind == "video_style":
            # Image-to-video animation / stylization (uses image-to-video models).
            # For character/face replacement in a video, this should drive the
            # Kling motion-control model instead of the default WAN I2V model.

            step_title = str(config.get("title") or "Style Video")
            step_description = str(config.get("description") or "Animate or stylize uploaded images into videos.")
            step_prompt = str(config.get("prompt") or user_request or "")
            tool_name = str(config.get("tool_name") or "")

            is_char_replace = _detect_character_replacement_intent(user_request, step_title, step_prompt) or "video.gen.video_to_video_kling_motion" in tool_name

            default_model = "kwaivgi/kling-v2.6-motion-control" if is_char_replace else "wan-video/wan-2.5-i2v-fast"

            steps.append({
                "id": step_id,
                "title": step_title,
                "description": step_description,
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {"key": "model_id", "label": "Model ID", "default_value": default_model},
                    {"key": "prompt", "label": "Prompt", "default_value": step_prompt},
                ],
                "media_type": "video",
                "origin": "agent",
            })

        elif kind == "video_character_replace":
            # Reference-image + reference-video motion transfer using Kling.
            steps.append({
                "id": step_id,
                "title": step_title or "Character Replacement (Kling)",
                "description": step_description or "Transfer motion from a reference video onto a reference image.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {"key": "model_id", "label": "Model ID", "default_value": "kwaivgi/kling-v2.6-motion-control"},
                    {"key": "prompt", "label": "Prompt", "default_value": step_prompt},
                ],
                "media_type": "video",
                "origin": "agent",
            })
        
        elif kind == "auto_caption":
            # Video-to-video auto captioning over existing clips
            steps.append({
                "id": step_id,
                "title": step_title or "Auto Caption Video",
                "description": step_description or "Automatically add captions/subtitles to your videos.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider ID", "default_value": provider_id},
                    {
                        "key": "model_id",
                        "label": "Model ID",
                        "default_value": "shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504",
                    },
                ],
                "media_type": "video",
                "origin": "agent",
            })
        
        elif kind == "editor":
            # Find the previous step to set media_source_step_id
            prev_step_id = steps[-1]["id"] if steps else None
            steps.append({
                "id": step_id,
                "title": "Editor",
                "description": step_description or "Open the editor to refine selections, masks, or timing.",
                "component_type": "button_action",
                "required_parameters": [],
                "requires_editor_input": True,
                "editor_mode": "foreground_selection",
                "editor_prompt": "Draw a selection around the subject or object to keep or remove.",
                "media_source_step_id": prev_step_id,
                "origin": "agent",
            })
        
        elif kind == "upscale":
            # AI-powered image upscaling/super-resolution
            title = config.get("title", "Upscale Images")
            steps.append({
                "id": step_id,
                "title": title,
                "description": step_description or "Enhance and upscale images to higher resolution.",
                "component_type": "button_action",
                "required_parameters": [
                    {"key": "provider_id", "label": "Provider", "default_value": provider_id},
                    {"key": "model_id", "label": "Model", "default_value": "philz1337x/clarity-upscaler"},
                ],
                "origin": "agent",
            })

        elif kind == "tts":
            # Text-to-speech voice generation (no uploads required)
            # Script/text comes from the arranger prompt or the original user_request.
            steps.append({
                "id": step_id,
                "title": step_title or "Generate Voice",
                "description": step_description or "Generate audio from text using AI voices.",
                "component_type": "button_action",
                # Hint to the frontend that this step primarily produces audio
                # so ResultsPanel and timelines can treat outputs as audio clips.
                "media_type": "audio",
                "required_parameters": [
                    {"key": "voice_id", "label": "Voice ID", "default_value": ""},
                    {"key": "model_id", "label": "Model ID", "default_value": "eleven_multilingual_v2"},
                    {"key": "text", "label": "Script", "default_value": step_prompt},
                ],
                "origin": "agent",
            })

        elif kind == "download":
            defaults = _default_title_description_for_kind("download")
            steps.append({
                "id": step_id,
                "title": str(config.get("title") or defaults.get("title") or "Download Results"),
                "description": str(config.get("description") or defaults.get("description") or "Download your generated results."),
                "component_type": "download",
                "required_parameters": [],
                "origin": "agent",
            })
    
    return steps


def build_steps_from_arrangement(
    step_kinds: List[str],
    user_request: str,
    provider_id: str = "replicate",
    model_id: str = "bytedance/seedream-4",
) -> List[Dict[str, Any]]:
    """Legacy: Convert step kinds to steps (for backwards compat)."""
    step_configs = [{"kind": k} for k in step_kinds]
    return build_steps_from_configs(step_configs, user_request, provider_id, model_id)


def build_workflow_spec_from_configs(
    step_configs: List[Dict[str, Any]],
    user_request: str,
    workflow_name: str = "Generated Workflow",
    provider_id: str = "replicate",
    model_id: str = "bytedance/seedream-4",
) -> Dict[str, Any]:
    """Convert step configurations into a WorkflowSpec payload.

    This is used by the worker to build a deterministic WorkflowSpec that
    the compiler will turn into a PlanV2 graph. We intentionally keep this
    logic lightweight and heuristic-based.

    For pure text-to-image Generate steps, we also detect when the user is
    asking for dependent / variation-style images (e.g., multiple POVs of
    the same subject). In those cases we emit the sequential variant of the
    tool (image.gen.text_to_image_sequential) instead of the batch variant,
    so that later items can depend on earlier outputs.

    Uses ${step.<step_id>.<key>} placeholders in tool params so values are
    resolved at runtime from UI inputs.
    """
    # Enforce canonical titles per step kind while preserving explicit descriptions.
    step_configs = [_apply_generic_title_description(c) for c in (step_configs or [])]

    spec_steps = []
    
    for i, config in enumerate(step_configs):
        kind = config.get("kind")
        step_id = f"step_{i+1}_{kind}"
        prev_step = spec_steps[-1] if spec_steps else None
        prev_step_id = prev_step["id"] if isinstance(prev_step, dict) else None
        prev_kind = prev_step.get("kind") if isinstance(prev_step, dict) else None
        # upload, generate, video_generate, and tts do not depend on previous steps
        input_from = [prev_step_id] if prev_step_id and kind not in ["upload", "generate", "video_generate", "tts"] else []
        description = str(config.get("description") or _default_title_description_for_kind(str(kind or "")).get("description") or "")
        
        if kind == "upload":
            # Mirror upload semantics from the arranger config: allow the
            # caller/LLM to specify whether this is an image or video upload.
            raw_allowed = config.get("allowed_file_types")
            allowed: list[str]
            if isinstance(raw_allowed, list) and all(isinstance(t, str) for t in raw_allowed):
                allowed = _normalize_upload_file_types(raw_allowed)
            else:
                allowed = ["image", "video"]

            raw_max_files = config.get("max_files")
            if isinstance(raw_max_files, int) and raw_max_files > 0:
                max_files = raw_max_files
            else:
                max_files = 8

            title = str(config.get("title") or "Upload Media")

            spec_steps.append({
                "id": step_id,
                "kind": "upload",
                "title": title,
                "description": description,
                "input_from": [],
                "ui": {
                    "component_type": "upload",
                    "props": {"max_files": max_files, "allowed_file_types": allowed},
                },
            })

        elif kind == "analyze_video":
            title = str(config.get("title") or "Analyze Reference Media")
            spec_steps.append({
                "id": step_id,
                "kind": "analyze_video",
                "title": title,
                "description": description,
                "input_from": input_from,
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Analyze reference media",
                    },
                },
            })
        
        elif kind == "generate":
            # Decide whether this Generate step should use sequential T2I
            title = str(config.get("title") or "Generate Images")
            desc_or_prompt = str(config.get("prompt") or user_request or "")
            use_sequential = _detect_dependency_pattern_for_generate(user_request, title, desc_or_prompt)
            tool_name = "image.gen.text_to_image_sequential" if use_sequential else "image.gen.text_to_image_batch"

            spec_steps.append({
                "id": step_id,
                "kind": "generate",
                "title": title,
                "description": description,
                "input_from": [],
                "tool": {
                    "name": tool_name,
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Generate images",
                        "sequential": use_sequential,
                    },
                },
            })

        elif kind == "video_generate":
            # Pure text-to-video generation (no input images required)
            title = str(config.get("title") or "Generate Video")
            spec_steps.append({
                "id": step_id,
                "kind": "video_generate",
                "title": title,
                "description": description,
                "input_from": [],
                "tool": {
                    "name": "video.gen.text_to_video_batch",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Generate video",
                    },
                },
            })

        elif kind == "auto_caption":
            # Video-to-video auto captioning over existing clips (no items here;
            # the compiler will inject items with video_uri/output_uri based on
            # dataset assets for this step).
            title = str(config.get("title") or "Auto Caption Video")
            spec_steps.append({
                "id": step_id,
                "kind": "auto_caption",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": "video.gen.auto_caption_batch",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Auto caption video",
                    },
                },
            })

        elif kind == "style":
            # Style steps operate on uploaded images (image-to-image). For requests that
            # clearly ask for multiple views/POVs/variations of the SAME subject, we
            # still keep this as a single style step but switch the underlying tool to
            # the sequential text-to-image variant so later prompts can depend on
            # earlier outputs.
            title = str(config.get("title") or "Apply Styles")
            desc_or_prompt = str(config.get("prompt") or user_request or "")
            use_sequential = _detect_dependency_pattern_for_generate(user_request, title, desc_or_prompt)
            tool_name = "image.gen.text_to_image_sequential" if use_sequential else "image.gen.text_to_image_batch"

            spec_steps.append({
                "id": step_id,
                "kind": "style",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": tool_name,
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Apply style",
                        "sequential": use_sequential,
                    },
                },
            })

        elif kind == "video_style":
            # Image-to-video animation / stylization. By default this uses the
            # batch image-to-video tool, but callers may override the tool
            # name via config["tool_name"] (e.g., to use
            # "video.gen.image_to_video_sequential" for chained clips).
            #
            # For Kling motion-control / character-replacement style requests
            # (including motion control + camera moves over static photos), we
            # should ALWAYS route this step to the dedicated Kling
            # video-to-video tool so that downstream compiler/materializer
            # logic can correctly wire image+video pairs instead of treating
            # it as generic image-to-video.
            title = str(config.get("title") or "Style Video")
            desc_or_prompt = str(config.get("prompt") or user_request or "")

            raw_tool_name = str(config.get("tool_name") or "").strip()
            default_tool_name = raw_tool_name or "video.gen.image_to_video_batch"

            is_char_replace = False
            try:
                is_char_replace = _detect_character_replacement_intent(
                    user_request,
                    title,
                    desc_or_prompt,
                )
            except Exception:
                is_char_replace = False

            if is_char_replace or "video.gen.video_to_video_kling_motion" in raw_tool_name:
                tool_name = "video.gen.video_to_video_kling_motion"
            else:
                tool_name = default_tool_name
            spec_steps.append({
                "id": step_id,
                "kind": "video_style",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": tool_name,
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Generate video",
                    },
                },
            })

        elif kind == "video_character_replace":
            # Kling motion-control / character replacement: always use the
            # dedicated video-to-video Kling tool so the materializer can map
            # the driving image and reference video correctly.
            title = str(config.get("title") or "Character Replacement (Kling)")
            spec_steps.append({
                "id": step_id,
                "kind": "video_character_replace",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": "video.gen.video_to_video_kling_motion",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Run character replacement",
                    },
                },
            })

        elif kind == "video_lipsync":
            # Lip sync an existing video to a separate audio/voiceover track.
            # This is a video-to-video edit that uses the video.gen.video_lipsync_batch
            # tool under the hood.
            title = str(config.get("title") or "Lip Sync Video")
            spec_steps.append({
                "id": step_id,
                "kind": "video_lipsync",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": "video.gen.video_lipsync_batch",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Lip sync video",
                    },
                },
            })

        elif kind == "blend":
            # Multi-image blend/composite step using image.gen.blend_images_batch.
            # This step consumes images from previous steps via dataset_assets; the
            # materializer will aggregate all selected image URIs into a single
            # items[0].image_uris array at runtime.
            spec_steps.append({
                "id": step_id,
                "kind": "blend",
                "title": config.get("title", "Blend / Composite Images"),
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": "image.gen.blend_images_batch",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "prompt": f"${{step.{step_id}.prompt}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {"button_label": "Blend images"},
                },
            })
        
        elif kind == "editor":
            spec_steps.append({
                "id": step_id,
                "kind": "custom_tool",
                "title": str(config.get("title") or "Editor"),
                "description": description,
                "input_from": input_from,
                "ui": {
                    "component_type": "button_action",
                    "props": {"role": "editor"},
                },
            })
        
        elif kind == "upscale":
            # AI-powered image upscaling
            title = config.get("title", "Upscale Images")
            
            spec_steps.append({
                "id": step_id,
                "kind": "upscale",
                "title": title,
                "description": description,
                "input_from": input_from,
                "tool": {
                    "name": "image.gen.upscale_batch",
                    "params": {
                        "provider_id": f"${{step.{step_id}.provider_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Upscale images",
                        "default_provider": provider_id,
                        "default_model": "philz1337x/clarity-upscaler",
                    },
                },
            })

        elif kind == "tts":
            # Voice text-to-speech generation (pure audio, no image/video tools)
            title = str(config.get("title") or "Generate Voice")
            spec_steps.append({
                "id": step_id,
                "kind": "tts",
                "title": title,
                "description": description,
                "input_from": [],  # TTS does not depend on previous steps
                "tool": {
                    "name": "voice.gen.text_to_speech",
                    "params": {
                        "voice_id": f"${{step.{step_id}.voice_id}}",
                        "model_id": f"${{step.{step_id}.model_id}}",
                        "text": f"${{step.{step_id}.text}}",
                    },
                },
                "ui": {
                    "component_type": "button_action",
                    "props": {
                        "button_label": "Generate audio",
                    },
                },
            })

        elif kind == "download":
            spec_steps.append({
                "id": step_id,
                "kind": "download",
                "title": str(config.get("title") or "Download Results"),
                "description": description,
                "input_from": input_from,
                "ui": {
                    "component_type": "download",
                    "props": {},
                },
            })
    
    return {
        "id": "arranged_workflow",
        "name": workflow_name,
        "version": 1,
        "steps": spec_steps,
    }


def build_workflow_spec_from_arrangement(
    step_kinds: List[str],
    user_request: str,
    workflow_name: str = "Generated Workflow",
    provider_id: str = "replicate",
    model_id: str = "bytedance/seedream-4",
) -> Dict[str, Any]:
    """Legacy: Convert step kinds to spec (for backwards compat)."""
    step_configs = [{"kind": k} for k in step_kinds]
    return build_workflow_spec_from_configs(step_configs, user_request, workflow_name, provider_id, model_id)
