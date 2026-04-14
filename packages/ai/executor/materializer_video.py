from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple
import os

from shared.models.video_providers import (
    get_type_a_multi_image_mode_for_model,
    get_video_style_type_for_model,
    plan_video_style_execution,
)


def _to_bool_local(val: Any) -> Optional[bool]:
    """Local copy of the _to_bool helper to avoid importing materializer.

    Mirrors ai.executor.materializer._to_bool behavior.
    """

    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        v = val.strip().lower()
        if v in {"true", "1", "yes", "y"}:
            return True
        if v in {"false", "0", "no", "n"}:
            return False
    if isinstance(val, (int, float)):
        return bool(val)
    return None


def plan_video_style_if_applicable(
    *,
    full_tool_name: Optional[str],
    is_video_tool: bool,
    step_id_ctx: Optional[str],
    parent_iters: Optional[List[Dict[str, Any]]],
    run_ctx: Dict[str, Any],
    run_id: Optional[str],
) -> Tuple[
    bool,
    Optional[str],
    Optional[Dict[str, Any]],
    Optional[str],
    List[str],
    List[str],
    List[str],
    int,
    int,
    bool,
]:
    """Wrapper around the existing inline video-style planning logic.

    This function is an exact extraction of the block in materializer.execute_plan_v2
    that:
      - inspects parent_iters and step_input_values for a video style step
      - calls plan_video_style_execution when appropriate
      - returns flags and derived values used later when building
        video_style_items_agg.

    Behavior is preserved; no functional changes.
    """

    video_style_invalid = False
    video_style_error: Optional[str] = None
    video_style_plan: Optional[Dict[str, Any]] = None
    style_type_vs: Optional[str] = None
    prompt_lines_vs: List[str] = []
    image_uris_vs: List[str] = []
    video_uris_vs: List[str] = []
    num_images_vs = 0
    num_prompts_vs = 0
    chain_flag_vs = False

    try:
        if (
            is_video_tool
            and isinstance(full_tool_name, str)
            and full_tool_name in {
                "video.gen.image_to_video_batch",
                "video.gen.image_to_video_sequential",
                "video.gen.text_to_video_batch",
            }
            and step_id_ctx
        ):
            image_exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
            video_exts = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
            num_images_vs = 0
            has_video_assets_vs = False
            for ic in parent_iters or []:
                if not isinstance(ic, dict):
                    continue
                u = ic.get("asset_uri")
                if not isinstance(u, str) or not u:
                    continue
                u_str = str(u)
                u_core = u_str.split("?", 1)[0].split("#", 1)[0]
                import os as _os

                ext = _os.path.splitext(u_core)[1].lower()
                if ext in image_exts:
                    num_images_vs += 1
                    image_uris_vs.append(u)
                elif ext in video_exts:
                    has_video_assets_vs = True
                    video_uris_vs.append(u)

            siv_vs = run_ctx.get("step_input_values") or {}
            step_vals_vs = siv_vs.get(step_id_ctx) or {}
            prompt_raw_vs = ""
            provider_vs: Optional[str] = None
            model_vs: Optional[str] = None
            if isinstance(step_vals_vs, dict):
                v_prompt = step_vals_vs.get("prompt") or step_vals_vs.get("prompts")
                if isinstance(v_prompt, str):
                    prompt_raw_vs = v_prompt
                cp_raw = step_vals_vs.get("chain_prompts")

                b_cp = _to_bool_local(cp_raw)
                if b_cp is not None:
                    chain_flag_vs = b_cp
                prov_raw = step_vals_vs.get("provider_id")
                if isinstance(prov_raw, str) and prov_raw:
                    provider_vs = prov_raw
                model_raw = step_vals_vs.get("model_id")
                if isinstance(model_raw, str) and model_raw:
                    model_vs = model_raw

            prompt_lines_vs = []
            if isinstance(prompt_raw_vs, str):
                prompt_lines_vs = [ln.strip() for ln in prompt_raw_vs.splitlines() if ln.strip()]
            num_prompts_vs = len(prompt_lines_vs)

            if has_video_assets_vs and num_images_vs == 0:
                video_style_invalid = True
                video_style_error = (
                    "Video style only supports image inputs. Remove video inputs or use "
                    "a different step for video-to-video editing."
                )
            else:
                style_type_vs = None
                type_a_multi_image_mode_vs: Optional[str] = None
                try:
                    if provider_vs and model_vs:
                        style_type_vs = get_video_style_type_for_model(provider_vs, model_vs)
                        type_a_multi_image_mode_vs = get_type_a_multi_image_mode_for_model(provider_vs, model_vs)
                except Exception:
                    style_type_vs = None
                    type_a_multi_image_mode_vs = None
                if style_type_vs:
                    try:
                        plan_vs = plan_video_style_execution(
                            style_type_vs,
                            num_images_vs,
                            num_prompts_vs,
                            chain_flag_vs,
                            type_a_multi_image_mode_vs,
                        )
                        if not plan_vs.get("ok", False):
                            err_vs = plan_vs.get("error")
                            if isinstance(err_vs, str) and err_vs.strip():
                                video_style_invalid = True
                                video_style_error = err_vs.strip()
                        else:
                            video_style_plan = plan_vs
                    except Exception:
                        pass

    except Exception:
        video_style_invalid = False
        video_style_error = None

    return (
        video_style_invalid,
        video_style_error,
        video_style_plan,
        style_type_vs,
        prompt_lines_vs,
        image_uris_vs,
        video_uris_vs,
        num_images_vs,
        num_prompts_vs,
        chain_flag_vs,
    )


def build_video_style_items_agg(
    *,
    full_tool_name: Optional[str],
    style_type_vs: Optional[str],
    video_style_plan: Optional[Dict[str, Any]],
    prompt_lines_vs: List[str],
    image_uris_vs: List[str],
    video_uris_vs: List[str],
    num_images_vs: int,
    chain_flag_vs: bool,
    run_ctx: Dict[str, Any],
    run_id: Optional[str],
    step_id_ctx: Optional[str],
) -> Tuple[Optional[str], Optional[List[Dict[str, Any]]]]:
    """Build aggregated items for video style tools based on a style plan.

    This is a direct extraction of the block that computes video_style_items_agg
    and may also mutate full_tool_name based on style type and chain_prompts.
    """

    if not (video_style_plan and isinstance(style_type_vs, str) and isinstance(full_tool_name, str)):
        return full_tool_name, None

    clips_vs = video_style_plan.get("clips") or []
    if not isinstance(clips_vs, list) or not clips_vs:
        return full_tool_name, None

    try:
        rid_vs = run_ctx.get("id") if isinstance(run_ctx, dict) else None
    except Exception:
        rid_vs = None
    rid_vs = rid_vs or run_id or "run"
    step_vs = step_id_ctx or "video"
    base_dir_vs = f"static://processed/{rid_vs}/{step_vs}/video"

    def _vs_prompt_for_index(pi: Any) -> Optional[str]:
        try:
            if not isinstance(pi, int):
                return None
            if pi < 0 or pi >= len(prompt_lines_vs):
                return None
            return prompt_lines_vs[pi]
        except Exception:
            return None

    st_vs = style_type_vs.upper()

    # Dynamically choose the concrete video.gen.* tool based on style type
    # and the chain_prompts flag.
    try:
        if st_vs == "C":
            # Prefer text-to-video when there are no image inputs; if the
            # user has selected one or more images (image_uris_vs), treat
            # this as image-conditioned video instead so downstream tools
            # always receive a valid init image.
            if image_uris_vs:
                if full_tool_name != "video.gen.image_to_video_batch":
                    full_tool_name = "video.gen.image_to_video_batch"
            else:
                if full_tool_name != "video.gen.text_to_video_batch":
                    full_tool_name = "video.gen.text_to_video_batch"
        elif st_vs == "A":
            if not image_uris_vs and not chain_flag_vs:
                if full_tool_name != "video.gen.text_to_video_batch":
                    full_tool_name = "video.gen.text_to_video_batch"
            elif chain_flag_vs and num_images_vs > 1:
                if full_tool_name != "video.gen.image_to_video_batch":
                    full_tool_name = "video.gen.image_to_video_batch"
            elif chain_flag_vs:
                if full_tool_name != "video.gen.image_to_video_sequential":
                    full_tool_name = "video.gen.image_to_video_sequential"
            else:
                if full_tool_name != "video.gen.image_to_video_batch":
                    full_tool_name = "video.gen.image_to_video_batch"
        elif st_vs == "B":
            if chain_flag_vs:
                if full_tool_name != "video.gen.image_to_video_sequential":
                    full_tool_name = "video.gen.image_to_video_sequential"
            else:
                if full_tool_name != "video.gen.image_to_video_batch":
                    full_tool_name = "video.gen.image_to_video_batch"
    except Exception:
        pass

    items_tmp: List[Dict[str, Any]] = []

    if full_tool_name == "video.gen.text_to_video_batch":
        for idx_vs, clip in enumerate(clips_vs):
            if not isinstance(clip, dict):
                continue
            pi = clip.get("prompt_index")
            p_txt = _vs_prompt_for_index(pi)
            out_uri_vs = f"{base_dir_vs}/clip_{idx_vs:03d}.mp4"
            it_vs: Dict[str, Any] = {"output_uri": out_uri_vs}
            if isinstance(p_txt, str) and p_txt:
                it_vs["prompt"] = p_txt
            items_tmp.append(it_vs)

    # Image-to-video batch for Type A/B using first/last/reference frames or
    # explicit per-clip image indices (for style type B).
    elif full_tool_name == "video.gen.image_to_video_batch":
        if st_vs == "A":
            if num_images_vs > 0 and image_uris_vs:
                for idx_vs, clip in enumerate(clips_vs):
                    if not isinstance(clip, dict):
                        continue
                    pi = clip.get("prompt_index")
                    p_txt = _vs_prompt_for_index(pi)
                    out_uri_vs = f"{base_dir_vs}/clip_{idx_vs:03d}.mp4"
                    it_vs: Dict[str, Any] = {"output_uri": out_uri_vs}
                    if isinstance(p_txt, str) and p_txt:
                        it_vs["prompt"] = p_txt
                    fi = clip.get("first_image_index")
                    li = clip.get("last_image_index")
                    refs = clip.get("reference_image_indices") or []
                    if isinstance(fi, int) and 0 <= fi < len(image_uris_vs):
                        it_vs["init_image_uri"] = image_uris_vs[fi]
                    if isinstance(li, int) and 0 <= li < len(image_uris_vs):
                        it_vs["end_image_uri"] = image_uris_vs[li]
                    ref_uris: List[str] = []
                    if isinstance(refs, list):
                        for r_i in refs:
                            if isinstance(r_i, int) and 0 <= r_i < len(image_uris_vs):
                                ref_uris.append(image_uris_vs[r_i])
                    if ref_uris:
                        # Worker expects ref_image_uris so it can resolve
                        # extra reference frames into local paths and pass
                        # them as extra_image_paths to the provider.
                        it_vs["ref_image_uris"] = ref_uris
                    if video_uris_vs:
                        it_vs["reference_video_uri"] = video_uris_vs[0]
                    items_tmp.append(it_vs)
        else:
            for idx_vs, clip in enumerate(clips_vs):
                if not isinstance(clip, dict):
                    continue
                pi = clip.get("prompt_index")
                p_txt = _vs_prompt_for_index(pi)
                out_uri_vs = f"{base_dir_vs}/clip_{idx_vs:03d}.mp4"
                it_vs: Dict[str, Any] = {"output_uri": out_uri_vs}
                if isinstance(p_txt, str) and p_txt:
                    it_vs["prompt"] = p_txt

                # For style type B, plan_video_style_execution encodes which
                # image(s) should be used for each clip via an image_indices
                # array. When num_prompts == num_images (or num_prompts == 1
                # with multiple images), this ensures we can pair each clip to
                # its corresponding input image instead of always reusing the
                # first one.
                if st_vs == "B":
                    img_indices = clip.get("image_indices") or []
                    if isinstance(img_indices, list) and img_indices:
                        first_idx = img_indices[0]
                        if isinstance(first_idx, int) and 0 <= first_idx < len(image_uris_vs):
                            it_vs["init_image_uri"] = image_uris_vs[first_idx]

                items_tmp.append(it_vs)

    # Image-to-video sequential for prompt chaining. Build one item per planned
    # clip with explicit per-item prompts and chaining hints so the worker can
    # feed the previous clip's last frame into the next clip.
    elif full_tool_name == "video.gen.image_to_video_sequential":
        for idx_vs, clip in enumerate(clips_vs):
            if not isinstance(clip, dict):
                continue

            pi = clip.get("prompt_index")
            p_txt = _vs_prompt_for_index(pi)
            out_uri_vs = f"{base_dir_vs}/clip_{idx_vs:03d}.mp4"
            it_vs: Dict[str, Any] = {"output_uri": out_uri_vs}
            if isinstance(p_txt, str) and p_txt:
                it_vs["prompt"] = p_txt

            explicit_conditioning_set = False

            fi = clip.get("first_image_index")
            if isinstance(fi, int) and 0 <= fi < len(image_uris_vs):
                it_vs["init_image_uri"] = image_uris_vs[fi]
                explicit_conditioning_set = True

            if st_vs == "A":
                li = clip.get("last_image_index")
                if isinstance(li, int) and 0 <= li < len(image_uris_vs):
                    it_vs["end_image_uri"] = image_uris_vs[li]
                    explicit_conditioning_set = True

                refs = clip.get("reference_image_indices") or []
                ref_uris: List[str] = []
                if isinstance(refs, list):
                    for r_i in refs:
                        if isinstance(r_i, int) and 0 <= r_i < len(image_uris_vs):
                            ref_uris.append(image_uris_vs[r_i])
                if ref_uris:
                    it_vs["ref_image_uris"] = ref_uris
                    explicit_conditioning_set = True

                if video_uris_vs:
                    it_vs["reference_video_uri"] = video_uris_vs[0]
                    explicit_conditioning_set = True

            if not explicit_conditioning_set and st_vs == "B":
                img_indices = clip.get("image_indices") or []
                if isinstance(img_indices, list) and img_indices:
                    first_idx = img_indices[0]
                    if isinstance(first_idx, int) and 0 <= first_idx < len(image_uris_vs):
                        it_vs["init_image_uri"] = image_uris_vs[first_idx]
                        explicit_conditioning_set = True

            if not explicit_conditioning_set:
                if idx_vs == 0:
                    if image_uris_vs:
                        it_vs["init_image_uri"] = image_uris_vs[0]
                    else:
                        it_vs["text_only"] = True
                else:
                    it_vs["init_from_prev"] = True

            items_tmp.append(it_vs)

    video_style_items_agg = items_tmp or None
    return full_tool_name, video_style_items_agg


def detect_two_frame_video_batch(
    *,
    full_tool_name: Optional[str],
    video_style_items_agg: Optional[List[Dict[str, Any]]],
    parent_iters: Optional[List[Dict[str, Any]]],
) -> Tuple[bool, Optional[str], Optional[str]]:
    """Detect the two-frame image-to-video batch heuristic conditions.

    Extracted from materializer.execute_plan_v2. Returns a flag plus the
    first/last image URIs when:

      - tool is video.gen.image_to_video_batch
      - there is no video_style_items_agg
      - there are exactly two dataset assets with valid URIs
    """

    two_frame_video_batch = False
    two_frame_first_uri: Optional[str] = None
    two_frame_last_uri: Optional[str] = None

    if (
        isinstance(full_tool_name, str)
        and full_tool_name == "video.gen.image_to_video_batch"
        and not video_style_items_agg
    ):
        try:
            if isinstance(parent_iters, list) and len(parent_iters) == 2:
                it0 = parent_iters[0] if isinstance(parent_iters[0], dict) else None
                it1 = parent_iters[1] if isinstance(parent_iters[1], dict) else None
                u0 = it0.get("asset_uri") if isinstance(it0, dict) else None
                u1 = it1.get("asset_uri") if isinstance(it1, dict) else None
                if isinstance(u0, str) and u0 and isinstance(u1, str) and u1:
                    two_frame_video_batch = True
                    two_frame_first_uri = u0
                    two_frame_last_uri = u1
        except Exception:
            two_frame_video_batch = False
            two_frame_first_uri = None
            two_frame_last_uri = None

    return two_frame_video_batch, two_frame_first_uri, two_frame_last_uri


def detect_kling_pair(
    *,
    full_tool_name: Optional[str],
    parent_iters: Optional[List[Dict[str, Any]]],
) -> Tuple[bool, Optional[str], Optional[str]]:
    """Detect a Kling motion image/video pairing from parent iters.

    Extracted from materializer.execute_plan_v2. Returns (kling_pair, image_uri, video_uri).
    """

    kling_pair = False
    kling_image_uri: Optional[str] = None
    kling_video_uri: Optional[str] = None

    if isinstance(full_tool_name, str) and full_tool_name == "video.gen.video_to_video_kling_motion":
        try:
            if isinstance(parent_iters, list) and len(parent_iters) >= 2:
                image_exts = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
                video_exts = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}

                image_candidate: Optional[str] = None
                video_candidate: Optional[str] = None
                ordered_uris: List[str] = []

                for it in parent_iters:
                    if not isinstance(it, dict):
                        continue
                    u = it.get("asset_uri")
                    if not isinstance(u, str) or not u:
                        continue
                    ordered_uris.append(u)
                    ext = os.path.splitext(str(u))[1].lower()
                    if ext in image_exts and image_candidate is None:
                        image_candidate = u
                    if ext in video_exts and video_candidate is None:
                        video_candidate = u

                if image_candidate and video_candidate:
                    kling_image_uri = image_candidate
                    kling_video_uri = video_candidate
                    kling_pair = True
                elif len(ordered_uris) >= 2:
                    # Fallback: use the first two URIs in order when we can't
                    # confidently detect image vs video by extension.
                    u0 = ordered_uris[0]
                    u1 = ordered_uris[1]
                    if isinstance(u0, str) and u0 and isinstance(u1, str) and u1:
                        kling_image_uri = u0
                        kling_video_uri = u1
                        kling_pair = True
        except Exception:
            kling_pair = False
            kling_image_uri = None
            kling_video_uri = None

    return kling_pair, kling_image_uri, kling_video_uri


def detect_lipsync_pair(
    *,
    full_tool_name: Optional[str],
    parent_iters: Optional[List[Dict[str, Any]]],
) -> Tuple[bool, Optional[str], Optional[str], Optional[str]]:
    """Detect a lipsync or talking-head media/audio pairing from parent iters.

    Extracted from materializer.execute_plan_v2. Returns
    (lipsync_pair, media_uri, audio_uri, media_kind).
    """

    lipsync_pair = False
    lipsync_media_uri: Optional[str] = None
    lipsync_audio_uri: Optional[str] = None
    lipsync_media_kind: Optional[str] = None

    if isinstance(full_tool_name, str) and full_tool_name == "video.gen.video_lipsync_batch":
        try:
            if isinstance(parent_iters, list) and len(parent_iters) >= 2:
                image_exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
                video_exts = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}
                audio_exts = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"}

                image_candidate: Optional[str] = None
                video_candidate: Optional[str] = None
                audio_candidate: Optional[str] = None
                ordered_uris: List[str] = []

                def _kind_for_iter(it: Dict[str, Any], uri: str) -> Optional[str]:
                    media_type = str(it.get("media_type") or "").strip().lower()
                    if media_type in {"image", "video", "audio"}:
                        return media_type
                    if media_type.startswith("image/"):
                        return "image"
                    if media_type.startswith("video/"):
                        return "video"
                    if media_type.startswith("audio/"):
                        return "audio"
                    ext = os.path.splitext(str(uri))[1].lower()
                    if ext in image_exts:
                        return "image"
                    if ext in video_exts:
                        return "video"
                    if ext in audio_exts:
                        return "audio"
                    return None

                for it in parent_iters:
                    if not isinstance(it, dict):
                        continue
                    u = it.get("asset_uri")
                    if not isinstance(u, str) or not u:
                        continue
                    ordered_uris.append(u)
                    kind = _kind_for_iter(it, u)
                    if kind == "image" and image_candidate is None:
                        image_candidate = u
                    if kind == "video" and video_candidate is None:
                        video_candidate = u
                    if kind == "audio" and audio_candidate is None:
                        audio_candidate = u

                if video_candidate and audio_candidate:
                    lipsync_media_uri = video_candidate
                    lipsync_audio_uri = audio_candidate
                    lipsync_media_kind = "video"
                    lipsync_pair = True
                elif image_candidate and audio_candidate:
                    lipsync_media_uri = image_candidate
                    lipsync_audio_uri = audio_candidate
                    lipsync_media_kind = "image"
                    lipsync_pair = True
                elif audio_candidate and len(ordered_uris) >= 2:
                    fallback_media = next((u for u in ordered_uris if u != audio_candidate), None)
                    if isinstance(fallback_media, str) and fallback_media:
                        lipsync_media_uri = fallback_media
                        lipsync_audio_uri = audio_candidate
                        lipsync_media_kind = "video" if fallback_media == video_candidate else "image"
                        lipsync_pair = True
                elif len(ordered_uris) >= 2:
                    u0 = ordered_uris[0]
                    u1 = ordered_uris[1]
                    if isinstance(u0, str) and u0 and isinstance(u1, str) and u1:
                        k0 = _kind_for_iter({"media_type": ""}, u0)
                        k1 = _kind_for_iter({"media_type": ""}, u1)
                        if k0 in {"image", "video"} and k1 == "audio":
                            lipsync_media_uri = u0
                            lipsync_audio_uri = u1
                            lipsync_media_kind = k0
                            lipsync_pair = True
                        elif k1 in {"image", "video"} and k0 == "audio":
                            lipsync_media_uri = u1
                            lipsync_audio_uri = u0
                            lipsync_media_kind = k1
                            lipsync_pair = True
        except Exception:
            lipsync_pair = False
            lipsync_media_uri = None
            lipsync_audio_uri = None
            lipsync_media_kind = None

    return lipsync_pair, lipsync_media_uri, lipsync_audio_uri, lipsync_media_kind
