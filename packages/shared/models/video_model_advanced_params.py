from __future__ import annotations

from typing import Any, Dict, List

# Static registry of advanced (non-basic) input parameters for video
# models. Basic fields like prompt / model / image / images are
# intentionally omitted so the UI can surface the remaining fields
# as "advanced" controls.

# Advanced params for Replicate-hosted video models
REPLICATE_VIDEO_MODEL_ADVANCED_PARAMS: Dict[str, List[Dict[str, Any]]] = {
    # google/veo-3.1 (Replicate)
    # Prompt and image are treated as basic inputs. Advanced controls
    # include duration, aspect_ratio, resolution, audio and reference
    # configuration.
    "google/veo-3.1": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Omit for random generations.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds.",
            "enum": [4, 6, 8],
            "default": 8,
        },
        {
            "key": "last_frame",
            "type": "string",
            "description": (
                "Ending image for interpolation. When provided together with an "
                "input image, creates a transition between the two images."
            ),
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution of the generated video.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Video aspect ratio.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate audio together with the video.",
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Description of what to exclude from the generated video.",
        },
        {
            "key": "reference_images",
            "type": "array",
            "description": (
                "1 to 3 reference images for subject-consistent (R2V) generation. "
                "Only works with 16:9 aspect ratio and 8-second duration. Last "
                "frame is ignored when reference images are provided."
            ),
        },
    ],

    # google/veo-3.1-fast (Replicate)
    # Same basic inputs as google/veo-3.1 but tuned for lower latency.
    "google/veo-3.1-fast": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Omit for random generations.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds.",
            "enum": [4, 6, 8],
            "default": 8,
        },
        {
            "key": "last_frame",
            "type": "string",
            "description": (
                "Ending image for interpolation. When provided together with an "
                "input image, creates a transition between the two images."
            ),
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution of the generated video.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Video aspect ratio.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate audio together with the video.",
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Description of what to exclude from the generated video.",
        },
    ],

    # wan-video/wan-2.6-t2v (Replicate)
    # Prompt is basic. Advanced controls: seed, size, audio, duration,
    # negative_prompt, enable_prompt_expansion, shot_type, generate_audio.
    "wan-video/wan-2.6-t2v": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed for reproducible generation.",
        },
        {
            "key": "size",
            "type": "string",
            "description": "Video resolution and aspect ratio.",
            "enum": [
                "1280*720",
                "720*1280",
                "960*960",
                "1088*832",
                "832*1088",
                "1920*1080",
                "1080*1920",
                "1440*1440",
                "1632*1248",
                "1248*1632",
            ],
            "default": "1280*720",
        },
        {
            "key": "audio",
            "type": "string",
            "description": (
                "Optional audio file (wav/mp3, 3-30s, ≤15MB) for voice or "
                "music synchronization."
            ),
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Duration of the generated video in seconds.",
            "enum": [5, 10, 15],
            "default": 5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt to avoid certain elements.",
            "default": "",
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "Enable the prompt optimizer.",
            "default": True,
        },
        {
            "key": "shot_type",
            "type": "string",
            "description": "Generate single-shot or multi-shot video planning.",
            "enum": ["multi", "single"],
            "default": "multi",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to automatically add audio to the generated video.",
            "default": True,
        },
    ],

    # wan-video/wan-2.6-i2v (Replicate)
    # image and prompt are basic. Advanced controls are similar to the
    # text-to-video variant with explicit resolution.
    "wan-video/wan-2.6-i2v": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed for reproducible generation.",
        },
        {
            "key": "audio",
            "type": "string",
            "description": (
                "Optional audio file (wav/mp3, 3-30s, ≤15MB) for voice or "
                "music synchronization."
            ),
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Duration of the generated video in seconds.",
            "enum": [5, 10, 15],
            "default": 5,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p", "1080p"],
            "default": "720p",
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt to avoid certain elements.",
            "default": "",
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "Enable the prompt optimizer.",
            "default": True,
        },
        {
            "key": "shot_type",
            "type": "string",
            "description": "Generate single-shot or multi-shot video planning.",
            "enum": ["multi", "single"],
            "default": "multi",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to automatically add audio to the generated video.",
            "default": True,
        },
    ],

    # pixverse/pixverse-v5 (Replicate)
    "pixverse/pixverse-v5": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "effect",
            "type": "string",
            "description": (
                "Special effect to apply to the video. V5 supports effects; "
                "does not work with last_frame_image."
            ),
            "enum": [
                "None",
                "Let's YMCA!",
                "Subject 3 Fever",
                "Ghibli Live!",
                "Suit Swagger",
                "Muscle Surge",
                "360° Microwave",
                "Warmth of Jesus",
                "Emergency Beat",
                "Anything, Robot",
                "Kungfu Club",
                "Mint in Box",
                "Retro Anime Pop",
                "Vogue Walk",
                "Mega Dive",
                "Evil Trigger",
            ],
            "default": "None",
        },
        {
            "key": "quality",
            "type": "string",
            "description": (
                "Resolution of the video. 360p and 540p cost the same; 720p "
                "and 1080p cost more. V5 supports 1080p with 8 second duration."
            ),
            "enum": ["360p", "540p", "720p", "1080p"],
            "default": "540p",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": (
                "Duration of the video in seconds. 8 second videos cost twice "
                "as much as 5 second videos. V5 supports 1080p with 8 second "
                "duration."
            ),
            "enum": [5, 8],
            "default": 5,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the video.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt to avoid certain elements in the video.",
            "default": "",
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": (
                "Optional last frame image. Use to generate a video that "
                "transitions from the first image to the last image. Must be "
                "used together with image."
            ),
        },
    ],

    # bytedance/seedance-1.5-pro (Replicate)
    "bytedance/seedance-1.5-pro": [
        {
            "key": "fps",
            "type": "integer",
            "description": "Frame rate (frames per second).",
            "enum": [24],
            "default": 24,
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds.",
            "enum": [4, 5, 6, 7, 8, 9, 10, 11, 12],
            "default": 5,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p", "1080p"],
            "default": "720p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Video aspect ratio. Ignored when an image is used as the "
                "starting frame."
            ),
            "enum": [
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16",
                "21:9",
                "9:21",
            ],
            "default": "16:9",
        },
        {
            "key": "camera_fixed",
            "type": "boolean",
            "description": "Whether to fix camera position.",
            "default": False,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": (
                "Generate audio synchronized with the video. When enabled, "
                "the model outputs a video with audio that matches the "
                "visuals."
            ),
            "default": True,
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": (
                "Optional last frame image. Only works when an image start "
                "frame is also provided."
            ),
        },
    ],

    "bytedance/seedance-2.0": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds. Set to -1 for intelligent duration.",
            "enum": [-1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p"],
            "default": "720p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Video aspect ratio.",
            "enum": ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
            "default": "16:9",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate synchronized audio with the video.",
            "default": True,
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": "Optional last frame image. Requires a first frame image and cannot be combined with reference images.",
        },
        {
            "key": "reference_images",
            "type": "array",
            "description": "Reference images for consistency, style guidance, and composition. Cannot be combined with first/last frame images.",
        },
        {
            "key": "reference_videos",
            "type": "array",
            "description": "Reference videos for motion transfer, style reference, and editing.",
        },
        {
            "key": "reference_audios",
            "type": "array",
            "description": "Reference audio files for audio-driven generation and lip-sync.",
        },
    ],

    "bytedance/seedance-2.0-fast": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds. Set to -1 for intelligent duration.",
            "enum": [-1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p"],
            "default": "720p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Video aspect ratio.",
            "enum": ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"],
            "default": "16:9",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate synchronized audio with the video.",
            "default": True,
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": "Optional last frame image. Requires a first frame image and cannot be combined with reference images.",
        },
        {
            "key": "reference_images",
            "type": "array",
            "description": "Reference images for consistency, style guidance, and composition. Cannot be combined with first/last frame images.",
        },
        {
            "key": "reference_videos",
            "type": "array",
            "description": "Reference videos for motion transfer, style reference, and editing.",
        },
        {
            "key": "reference_audios",
            "type": "array",
            "description": "Reference audio files for audio-driven generation and lip-sync.",
        },
    ],

    # bytedance/seedance-1-pro-fast (Replicate)
    "bytedance/seedance-1-pro-fast": [
        {
            "key": "fps",
            "type": "integer",
            "description": "Frame rate (frames per second).",
            "enum": [24],
            "default": 24,
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds.",
            "enum": [4, 5, 6, 7, 8, 9, 10, 11, 12],
            "default": 5,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Video aspect ratio. Ignored when an image is used as the "
                "starting frame."
            ),
            "enum": [
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16",
                "21:9",
                "9:21",
            ],
            "default": "16:9",
        },
        {
            "key": "camera_fixed",
            "type": "boolean",
            "description": "Whether to fix camera position.",
            "default": False,
        },
    ],

    # kwaivgi/kling-v2.6 (Replicate)
    "kwaivgi/kling-v2.6": [
        {
            "key": "duration",
            "type": "integer",
            "description": "Duration of the video in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the video.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": (
                "Generate audio for the video. When enabled, the model will "
                "create synchronized audio based on the video content."
            ),
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Things you do not want to see in the video.",
            "default": "",
        },
    ],

    # kwaivgi/kling-v2.6-motion-control (Replicate)
    # image and video are the core inputs. Advanced controls tune mode,
    # character orientation and whether to keep original sound.
    "kwaivgi/kling-v2.6-motion-control": [
        {
            "key": "mode",
            "type": "string",
            "description": (
                "Video generation mode. 'std': Standard (cost-effective). "
                "'pro': Professional mode (higher quality)."
            ),
            "enum": ["std", "pro"],
            "default": "std",
        },
        {
            "key": "keep_original_sound",
            "type": "boolean",
            "description": "Whether to keep the original sound of the video.",
            "default": True,
        },
        {
            "key": "character_orientation",
            "type": "string",
            "description": (
                "Generate the orientation of the characters in the video. "
                "'image': orientation matches the reference image (max 10s). "
                "'video': orientation matches the reference video (max 30s)."
            ),
            "enum": ["image", "video"],
            "default": "image",
        },
    ],

    # kwaivgi/kling-v2.5-turbo-pro (Replicate)
    "kwaivgi/kling-v2.5-turbo-pro": [
        {
            "key": "duration",
            "type": "integer",
            "description": "Duration of the video in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "end_image",
            "type": "string",
            "description": "Last frame of the video.",
        },
        {
            "key": "start_image",
            "type": "string",
            "description": "First frame of the video.",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the video.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Things you do not want to see in the video.",
            "default": "",
        },
    ],

    # minimax/hailuo-2.3 (Replicate)
    "minimax/hailuo-2.3": [
        {
            "key": "duration",
            "type": "integer",
            "description": (
                "Duration of the video in seconds. 10 seconds is only "
                "available for 768p resolution."
            ),
            "enum": [6, 10],
            "default": 6,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": (
                "Pick between 768p or 1080p resolution. 1080p supports only "
                "6-second duration."
            ),
            "enum": ["768p", "1080p"],
            "default": "768p",
        },
        {
            "key": "prompt_optimizer",
            "type": "boolean",
            "description": "Use the prompt optimizer.",
            "default": True,
        },
    ],

    # minimax/hailuo-2.3-fast (Replicate)
    "minimax/hailuo-2.3-fast": [
        {
            "key": "duration",
            "type": "integer",
            "description": (
                "Duration of the video in seconds. 10 seconds is only "
                "available for 768p resolution."
            ),
            "enum": [6, 10],
            "default": 6,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": (
                "Pick between 768p or 1080p resolution. 1080p supports only "
                "6-second duration."
            ),
            "enum": ["768p", "1080p"],
            "default": "768p",
        },
        {
            "key": "prompt_optimizer",
            "type": "boolean",
            "description": "Use the prompt optimizer.",
            "default": True,
        },
    ],

    # minimax/hailuo-02 (Replicate)
    "minimax/hailuo-02": [
        {
            "key": "duration",
            "type": "integer",
            "description": (
                "Duration of the video in seconds. 10 seconds is only "
                "available for 768p resolution."
            ),
            "enum": [6, 10],
            "default": 6,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": (
                "Pick between standard 512p, 768p, or pro 1080p resolution. "
                "The pro model is both higher resolution and higher quality."
            ),
            "enum": ["512p", "768p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": (
                "Last frame image for video generation. The final frame of the "
                "output video will match this image."
            ),
        },
        {
            "key": "prompt_optimizer",
            "type": "boolean",
            "description": "Use the prompt optimizer.",
            "default": True,
        },
    ],

    # minimax/hailuo-02-fast (Replicate)
    "minimax/hailuo-02-fast": [
        {
            "key": "go_fast",
            "type": "boolean",
            "description": "Generate videos faster with slightly lower quality.",
            "default": False,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Duration of the video in seconds.",
            "enum": [6, 10],
            "default": 6,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution to render (should be 512P).",
            "enum": ["512P"],
            "default": "512P",
        },
        {
            "key": "last_frame_image",
            "type": "string",
            "description": (
                "Last frame image for video generation. The final frame of the "
                "output video will match this image."
            ),
        },
        {
            "key": "prompt_optimizer",
            "type": "boolean",
            "description": "Use the prompt optimizer.",
            "default": True,
        },
    ],

    # openai/sora-2 (Replicate)
    "openai/sora-2": [
        {
            "key": "seconds",
            "type": "integer",
            "description": "Duration of the video in seconds.",
            "enum": [4, 8, 12],
            "default": 4,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Aspect ratio of the video. Portrait is 720x1280, landscape "
                "is 1280x720."
            ),
            "enum": ["portrait", "landscape"],
            "default": "portrait",
        },
        {
            "key": "openai_api_key",
            "type": "string",
            "description": (
                "Optional OpenAI API key. If provided, usage is billed "
                "directly by OpenAI."
            ),
        },
    ],

    # openai/sora-2-pro (Replicate)
    "openai/sora-2-pro": [
        {
            "key": "seconds",
            "type": "integer",
            "description": "Duration of the video in seconds.",
            "enum": [4, 8, 12],
            "default": 4,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution quality. Standard is 720p, high is 1024p.",
            "enum": ["standard", "high"],
            "default": "standard",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Aspect ratio of the video. Portrait is 720x1280, landscape "
                "is 1280x720."
            ),
            "enum": ["portrait", "landscape"],
            "default": "portrait",
        },
        {
            "key": "openai_api_key",
            "type": "string",
            "description": (
                "Optional OpenAI API key. If provided, usage is billed "
                "directly by OpenAI."
            ),
        },
    ],

    # kwaivgi/kling-lip-sync (Replicate)
    # text / video_id / video_url / audio_file are treated as core inputs.
    # Advanced controls include voice selection and speed.
    "kwaivgi/kling-lip-sync": [
        {
            "key": "voice_id",
            "type": "string",
            "description": (
                "Voice ID for speech synthesis when using text instead of "
                "audio."
            ),
            "enum": [
                "en_AOT",
                "en_oversea_male1",
                "en_girlfriend_4_speech02",
                "en_chat_0407_5-1",
                "en_uk_boy1",
                "en_PeppaPig_platform",
                "en_ai_huangzhong_712",
                "en_calm_story1",
                "en_uk_man2",
                "en_reader_en_m-v1",
                "en_commercial_lady_en_f-v1",
                "zh_genshin_vindi2",
                "zh_zhinen_xuesheng",
                "zh_tiyuxi_xuedi",
                "zh_ai_shatang",
                "zh_genshin_klee2",
                "zh_genshin_kirara",
                "zh_ai_kaiya",
                "zh_tiexin_nanyou",
                "zh_ai_chenjiahao_712",
                "zh_girlfriend_1_speech02",
                "zh_chat1_female_new-3",
                "zh_girlfriend_2_speech02",
                "zh_cartoon-boy-07",
                "zh_cartoon-girl-01",
                "zh_ai_huangyaoshi_712",
                "zh_you_pingjing",
                "zh_ai_laoguowang_712",
                "zh_chengshu_jiejie",
                "zh_zhuxi_speech02",
                "zh_uk_oldman3",
                "zh_laopopo_speech02",
                "zh_heainainai_speech02",
                "zh_dongbeilaotie_speech02",
                "zh_chongqingxiaohuo_speech02",
                "zh_chuanmeizi_speech02",
                "zh_chaoshandashu_speech02",
                "zh_ai_taiwan_man2_speech02",
                "zh_xianzhanggui_speech02",
                "zh_tianjinjiejie_speech02",
                "zh_diyinnansang_DB_CN_M_04-v2",
                "zh_yizhipiannan-v1",
                "zh_guanxiaofang-v2",
                "zh_tianmeixuemei-v1",
                "zh_daopianyansang-v1",
                "zh_mengwa-v1",
            ],
            "default": "en_AOT",
        },
        {
            "key": "voice_speed",
            "type": "number",
            "description": (
                "Speech rate when using synthesized voice (only used when "
                "using text instead of audio)."
            ),
            "minimum": 0.8,
            "maximum": 2,
            "default": 1,
        },
    ],

    # sync/lipsync-2-pro (Replicate)
    "sync/lipsync-2-pro": [
        {
            "key": "sync_mode",
            "type": "string",
            "description": (
                "Lipsync mode when audio and video durations are out of sync."
            ),
            "enum": ["loop", "bounce", "cut_off", "silence", "remap"],
            "default": "loop",
        },
        {
            "key": "temperature",
            "type": "number",
            "description": "How expressive lipsync can be (0-1).",
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "active_speaker",
            "type": "boolean",
            "description": (
                "Whether to detect the active speaker and focus lipsync on "
                "that person."
            ),
            "default": False,
        },
    ],

    # veed/fabric-1.0 (Replicate)
    # Basic fields: model, image, audio. Advanced: resolution.
    "veed/fabric-1.0": [
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution of the generated video.",
            "enum": ["480p", "720p"],
            "default": "720p",
        },
    ],

    # kwaivgi/kling-v3-video (Replicate)
    # Basic fields: model, prompt, start_image. Advanced: negative_prompt,
    # end_image, mode, aspect_ratio, duration, generate_audio, multi_prompt.
    "kwaivgi/kling-v3-video": [
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Things you do not want to see in the video. Max 2500 characters.",
            "default": "",
        },
        {
            "key": "end_image",
            "type": "string",
            "description": (
                "Last frame image. Requires start_image. Supports .jpg/.jpeg/.png, "
                "max 10MB, min 300px."
            ),
        },
        {
            "key": "mode",
            "type": "string",
            "description": "'standard' generates 720p, 'pro' generates 1080p.",
            "enum": ["standard", "pro"],
            "default": "pro",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio. Ignored when start_image is provided.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate native audio for the video.",
            "default": False,
        },
        {
            "key": "multi_prompt",
            "type": "string",
            "description": (
                "JSON array of shot definitions for multi-shot mode. Each shot: {\"prompt\": \"...\", \"duration\": N}. "
                "Max 6 shots, min 1s per shot, total must equal duration."
            ),
        },
    ],

    "kwaivgi/kling-v3-omni-video": [
        {
            "key": "mode",
            "type": "string",
            "description": "'standard' generates 720p, 'pro' generates 1080p.",
            "enum": ["standard", "pro"],
            "default": "pro",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "Video duration in seconds (3-15). Ignored for video editing (base).",
            "enum": [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "end_image",
            "type": "string",
            "description": (
                "Last frame image. Requires start_image. Supports .jpg/.jpeg/.png, "
                "max 10MB, min 300px."
            ),
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio. Required when not using start frame or video editing.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "multi_prompt",
            "type": "string",
            "description": (
                "JSON array of shot definitions for multi-shot mode. Each shot: {\"prompt\": \"...\", \"duration\": N}. "
                "Max 6 shots, min duration 1s per shot, total must equal duration."
            ),
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Generate native audio. Mutually exclusive with reference video.",
            "default": False,
        },
        {
            "key": "reference_video",
            "type": "string",
            "description": (
                "Reference video (.mp4/.mov). Duration 3-10s, resolution 720-2160px per side, "
                "max 200MB."
            ),
        },
        {
            "key": "reference_images",
            "type": "array",
            "description": (
                "Reference images for elements, scenes, or styles. Supports .jpg/.jpeg/.png. "
                "Max 7 without video, 4 with video."
            ),
        },
        {
            "key": "keep_original_sound",
            "type": "boolean",
            "description": "Keep original sound from reference video.",
            "default": True,
        },
        {
            "key": "video_reference_type",
            "type": "string",
            "description": (
                "How to use reference video: 'feature' for style/camera reference, "
                "'base' for video editing."
            ),
            "enum": ["feature", "base"],
            "default": "feature",
        },
    ],

    # shreejalmaharjan-27/tiktok-short-captions (Replicate)
    # Note: version suffix is stripped by get_video_model_advanced_params,
    # so we key by the base model id.
    "shreejalmaharjan-27/tiktok-short-captions": [
        {
            "key": "language",
            "type": "string",
            "description": (
                "Language spoken in the audio. Use 'auto' for automatic "
                "language detection."
            ),
        },
        {
            "key": "patience",
            "type": "number",
            "description": (
                "Optional patience value for beam decoding (see "
                "https://arxiv.org/abs/2204.05424). The default (1.0) is "
                "equivalent to conventional beam search."
            ),
        },
        {
            "key": "temperature",
            "type": "number",
            "description": "Sampling temperature for generation.",
            "default": 0,
        },
        {
            "key": "caption_size",
            "type": "integer",
            "description": (
                "Maximum number of words to generate in each caption "
                "window."
            ),
            "default": 30,
        },
        {
            "key": "initial_prompt",
            "type": "string",
            "description": (
                "Optional text to provide as a prompt for the first "
                "transcription window."
            ),
        },
        {
            "key": "highlight_color",
            "type": "string",
            "description": "Color of the highlight for the captioned text.",
            "default": "#39E508",
        },
        {
            "key": "suppress_tokens",
            "type": "string",
            "description": (
                "Comma-separated list of token ids to suppress during "
                "sampling; '-1' will suppress most special characters except "
                "common punctuation."
            ),
            "default": "-1",
        },
        {
            "key": "logprob_threshold",
            "type": "number",
            "description": (
                "If the average log probability is lower than this value, "
                "treat decoding as failed."
            ),
            "default": -1,
        },
        {
            "key": "no_speech_threshold",
            "type": "number",
            "description": (
                "If the probability of the <|nospeech|> token is higher than "
                "this value and decoding failed, consider the segment as "
                "silence."
            ),
            "default": 0.6,
        },
        {
            "key": "condition_on_previous_text",
            "type": "boolean",
            "description": (
                "If True, condition on previous output text as a prompt for "
                "the next window; disabling may reduce failure loops at the "
                "cost of consistency."
            ),
            "default": True,
        },
        {
            "key": "compression_ratio_threshold",
            "type": "number",
            "description": (
                "If gzip compression ratio exceeds this value, treat "
                "decoding as failed."
            ),
            "default": 2.4,
        },
        {
            "key": "temperature_increment_on_fallback",
            "type": "number",
            "description": (
                "Temperature increment to apply when falling back after a "
                "failed decoding attempt."
            ),
            "default": 0.2,
        },
    ],
}


# Advanced params for AtlasCloud-hosted video models
ATLASCLOUD_VIDEO_MODEL_ADVANCED_PARAMS: Dict[str, List[Dict[str, Any]]] = {
    # alibaba/wan-2.6/text-to-video (AtlasCloud)
    # Basic fields: model, prompt, size. Advanced: audio, duration,
    # enable_prompt_expansion, negative_prompt, seed, shot_type,
    # generate_audio.
    "alibaba/wan-2.6/text-to-video": [
        {
            "key": "audio",
            "type": "string",
            "description": "Audio URL to guide generation (optional).",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10, 15],
            "default": 5,
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "If set to true, the prompt optimizer will be enabled.",
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": (
                "The random seed to use for the generation. -1 means a random "
                "seed will be used."
            ),
            "default": -1,
        },
        {
            "key": "size",
            "type": "string",
            "description": "The size of the generated media in pixels (width*height).",
            "enum": [
                "1280*720",
                "720*1280",
                "960*960",
                "1088*832",
                "832*1088",
                "1920*1080",
                "1080*1920",
                "1440*1440",
                "1632*1248",
                "1248*1632",
            ],
            "default": "1280*720",
        },
        {
            "key": "shot_type",
            "type": "string",
            "description": (
                "Generate video in multi camera angles; only works when "
                "enable_prompt_expansion is true."
            ),
            "enum": ["multi", "single"],
            "default": "multi",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to automatically add audio to the generated video.",
            "default": True,
        },
    ],

    # alibaba/wan-2.6/image-to-video (AtlasCloud)
    # Basic fields: model, image, prompt, resolution. Advanced: audio,
    # duration, enable_prompt_expansion, negative_prompt, seed, shot_type,
    # generate_audio.
    "alibaba/wan-2.6/image-to-video": [
        {
            "key": "audio",
            "type": "string",
            "description": "Audio URL to guide generation (optional).",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10, 15],
            "default": 5,
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "If set to true, the prompt optimizer will be enabled.",
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the generated video.",
            "enum": ["720p", "1080p"],
            "default": "720p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": (
                "The random seed to use for the generation. -1 means a random "
                "seed will be used."
            ),
            "default": -1,
        },
        {
            "key": "shot_type",
            "type": "string",
            "description": (
                "Generate video in multi camera angles; only works when "
                "enable_prompt_expansion is true."
            ),
            "enum": ["multi", "single"],
            "default": "multi",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to automatically add audio to the generated video.",
            "default": True,
        },
    ],

    # alibaba/wan-2.6/image-to-video-flash (AtlasCloud)
    # Basic fields: model, image, prompt, resolution. Advanced: audio,
    # duration, enable_prompt_expansion, negative_prompt, seed, shot_type,
    # generate_audio.
    "alibaba/wan-2.6/image-to-video-flash": [
        {
            "key": "audio",
            "type": "string",
            "description": "Audio URL to guide generation (optional).",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "minimum": 5,
            "maximum": 15,
            "default": 5,
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "If set to true, the prompt optimizer will be enabled.",
            "default": True,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the generated video.",
            "enum": ["720p", "1080p"],
            "default": "720p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": (
                "The random seed to use for the generation. -1 means a random "
                "seed will be used."
            ),
            "default": -1,
        },
        {
            "key": "shot_type",
            "type": "string",
            "description": (
                "Generate video in multi camera angles; only works when "
                "enable_prompt_expansion is true."
            ),
            "enum": ["multi", "single"],
            "default": "multi",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to automatically add audio to the generated video.",
            "default": True,
        },
    ],

    # bytedance/seedance-v1.5-pro/text-to-video (AtlasCloud)
    "bytedance/seedance-v1.5-pro/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "21:9",
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16",
            ],
            "default": "16:9",
        },
        {
            "key": "camera_fixed",
            "type": "boolean",
            "description": "Whether to fix the camera position.",
            "default": False,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [4, 5, 6, 7, 8, 9, 10, 11, 12],
            "default": 5,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": True,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "480p"],
            "default": "720p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": (
                "The random seed to use for the generation. -1 means a random "
                "seed will be used."
            ),
            "default": -1,
        },
    ],

    # bytedance/seedance-v1.5-pro/image-to-video (AtlasCloud)
    "bytedance/seedance-v1.5-pro/image-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "21:9",
                "16:9",
                "4:3",
                "1:1",
                "3:4",
                "9:16",
            ],
        },
        {
            "key": "camera_fixed",
            "type": "boolean",
            "description": "Whether to fix the camera position.",
            "default": False,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [4, 5, 6, 7, 8, 9, 10, 11, 12],
            "default": 5,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": True,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "480p"],
            "default": "720p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": (
                "The random seed to use for the generation. -1 means a random "
                "seed will be used."
            ),
            "default": -1,
        },
    ],

    # google/veo3.1-fast/text-to-video (AtlasCloud)
    # Basic fields: model, prompt. Advanced: aspect_ratio, duration,
    # resolution, generate_audio, negative_prompt, seed.
    "google/veo3.1-fast/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the video.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [8, 4, 6],
            "default": 4,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": False,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "The random seed to use for the generation.",
        },
    ],

    # google/veo3.1-fast/image-to-video (AtlasCloud)
    # Basic fields: model, prompt, image, last_image. Advanced: aspect_ratio,
    # duration, generate_audio, negative_prompt, resolution, seed.
    "google/veo3.1-fast/image-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [8, 4, 6],
            "default": 4,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": False,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "The random seed to use for the generation.",
        },
    ],

    # google/veo3.1/text-to-video (AtlasCloud)
    # Basic fields: model, prompt. Advanced: aspect_ratio, duration,
    # resolution, generate_audio, negative_prompt, seed.
    "google/veo3.1/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the video.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [8, 4, 6],
            "default": 4,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": False,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "The random seed to use for the generation.",
        },
    ],

    # google/veo3.1/image-to-video (AtlasCloud)
    # Basic fields: model, prompt, image, last_image. Advanced: aspect_ratio,
    # duration, generate_audio, negative_prompt, resolution, seed.
    "google/veo3.1/image-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": ["16:9", "9:16"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [8, 4, 6],
            "default": 4,
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate audio.",
            "default": False,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["720p", "1080p"],
            "default": "1080p",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "The random seed to use for the generation.",
        },
    ],

    # kwaivgi/kling-v2.6-pro/text-to-video (AtlasCloud)
    # Basic fields: model, prompt. Advanced: aspect_ratio, cfg_scale,
    # duration, negative_prompt, sound.
    "kwaivgi/kling-v2.6-pro/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": ["1:1", "9:16", "16:9"],
            "default": "1:1",
        },
        {
            "key": "cfg_scale",
            "type": "number",
            "description": (
                "Flexibility in video generation; The higher the value, the "
                "lower the model’s degree of flexibility, and the stronger the "
                "relevance to the user’s prompt."
            ),
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "sound",
            "type": "boolean",
            "description": "Whether sound is generated simultaneously when generating a video",
            "default": True,
        },
    ],

    # kwaivgi/kling-v2.6-pro/image-to-video (AtlasCloud)
    # Basic fields: model, prompt, image. Advanced: cfg_scale, duration,
    # negative_prompt, sound.
    "kwaivgi/kling-v2.6-pro/image-to-video": [
        {
            "key": "cfg_scale",
            "type": "number",
            "description": (
                "Flexibility in video generation; The higher the value, the "
                "lower the model’s degree of flexibility, and the stronger the "
                "relevance to the user’s prompt."
            ),
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "sound",
            "type": "boolean",
            "description": "Whether sound is generated simultaneously when generating a video",
            "default": True,
        },
    ],

    # kwaivgi/kling-v2.5-turbo-pro/text-to-video (AtlasCloud)
    # Basic fields: model, prompt. Advanced: aspect_ratio, duration,
    # guidance_scale, negative_prompt.
    "kwaivgi/kling-v2.5-turbo-pro/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": ["1:1", "9:16", "16:9"],
            "default": "16:9",
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "guidance_scale",
            "type": "number",
            "description": "The guidance scale to use for the generation.",
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
    ],

    # kwaivgi/kling-v2.5-turbo-pro/image-to-video (AtlasCloud)
    # Basic fields: model, prompt, image, last_image. Advanced: duration,
    # guidance_scale, negative_prompt.
    "kwaivgi/kling-v2.5-turbo-pro/image-to-video": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "guidance_scale",
            "type": "number",
            "description": "The guidance scale to use for the generation.",
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
    ],

    # minimax/hailuo-2.3/t2v-pro (AtlasCloud)
    # Basic fields: model, prompt. Advanced: enable_prompt_expansion.
    "minimax/hailuo-2.3/t2v-pro": [
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": (
                "The model automatically optimizes incoming prompts to "
                "enhance output quality. This also activates the safety "
                "checker, which ensures content safety by detecting and "
                "filtering potential risks."
            ),
            "default": True,
        },
    ],

    # minimax/hailuo-2.3/i2v-pro (AtlasCloud)
    # Basic fields: model, image, prompt. Advanced: enable_prompt_expansion.
    "minimax/hailuo-2.3/i2v-pro": [
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": (
                "The model automatically optimizes incoming prompts to "
                "enhance output quality. This also activates the safety "
                "checker, which ensures content safety by detecting and "
                "filtering potential risks."
            ),
            "default": True,
        },
    ],

    # openai/sora-2/text-to-video-pro-developer (AtlasCloud)
    # Basic fields: model, prompt. Advanced: duration, size.
    "openai/sora-2/text-to-video-pro-developer": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated video in seconds.",
            "enum": [10, 15, 25],
            "default": 10,
        },
        {
            "key": "size",
            "type": "string",
            "description": "The size of the generated media in pixels (width*height).",
            "enum": ["720*1280", "1280*720"],
            "default": "720*1280",
        },
    ],

    # openai/sora-2/image-to-video-pro-developer (AtlasCloud)
    # Basic fields: model, prompt, image. Advanced: duration, size.
    "openai/sora-2/image-to-video-pro-developer": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated video in seconds.",
            "enum": [10, 15, 25],
            "default": 10,
        },
        {
            "key": "size",
            "type": "string",
            "description": "The size of the generated media in pixels (width*height).",
            "enum": ["720*1280", "1280*720"],
            "default": "720*1280",
        },
    ],

    # kwaivgi/kling-v2.6-pro/motion-control (AtlasCloud)
    # Basic fields: model, image, video, character_orientation, prompt.
    # Advanced: keep_original_sound (character_orientation is required but
    # treated as a primary control; we surface just keep_original_sound as
    # advanced here to avoid overloading the UI).
    "kwaivgi/kling-v2.6-pro/motion-control": [
        {
            "key": "character_orientation",
            "type": "string",
            "description": (
                "Generate the orientation of the characters in the video. "
                "'image': orientation matches the reference image. "
                "'video': orientation matches the reference video."
            ),
            "enum": ["image", "video"],
            "default": "image",
        },
        {
            "key": "keep_original_sound",
            "type": "boolean",
            "description": "Whether to keep the original sound of the video.",
            "default": True,
        },
    ],

    # bytedance/seedance-2.0 (AtlasCloud)
    "bytedance/seedance-2.0": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [-1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "ratio",
            "type": "string",
            "description": "Aspect ratio of the generated video.",
            "enum": ["16:9", "9:16", "4:3", "3:4", "21:9", "1:1", "adaptive"],
            "default": "adaptive",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p"],
            "default": "720p",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate native audio together with the video.",
            "default": True,
        },
        {
            "key": "watermark",
            "type": "boolean",
            "description": "Whether to add a watermark to the generated video.",
            "default": False,
        },
        {
            "key": "web_search",
            "type": "boolean",
            "description": "Enable AtlasCloud web search enhancement for text-to-video only.",
            "default": False,
        },
        {
            "key": "return_last_frame",
            "type": "boolean",
            "description": "Whether to return the last frame as a separate image.",
            "default": False,
        },
    ],

    # bytedance/seedance-2.0-fast (AtlasCloud)
    "bytedance/seedance-2.0-fast": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [-1, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            "default": 5,
        },
        {
            "key": "ratio",
            "type": "string",
            "description": "Aspect ratio of the generated video.",
            "enum": ["16:9", "9:16", "4:3", "3:4", "21:9", "1:1", "adaptive"],
            "default": "adaptive",
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "Video resolution.",
            "enum": ["480p", "720p"],
            "default": "720p",
        },
        {
            "key": "generate_audio",
            "type": "boolean",
            "description": "Whether to generate native audio together with the video.",
            "default": True,
        },
        {
            "key": "watermark",
            "type": "boolean",
            "description": "Whether to add a watermark to the generated video.",
            "default": False,
        },
        {
            "key": "return_last_frame",
            "type": "boolean",
            "description": "Whether to return the last frame as a separate image.",
            "default": False,
        },
    ],

    # minimax/hailuo-02/pro (AtlasCloud)
    # App-level model covers both T2V and I2V via payload. Basic fields:
    # model, prompt, image. Advanced: duration, enable_prompt_expansion.
    "minimax/hailuo-02/pro": [
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [6],
            "default": 6,
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": (
                "The model automatically optimizes incoming prompts to "
                "enhance output quality. This also activates the safety "
                "checker, which ensures content safety by detecting and "
                "filtering potential risks."
            ),
            "default": False,
        },
    ],

    # kwaivgi/kling-lipsync/text-to-video (AtlasCloud)
    # Basic fields: model, video, text, voice_id. Advanced: voice_speed,
    # voice_language.
    "kwaivgi/kling-lipsync/text-to-video": [
        {
            "key": "voice_id",
            "type": "string",
            "description": "Voice ID to use for speech synthesis",
            "enum": [
                "genshin_vindi2",
                "zhinen_xuesheng",
                "AOT",
                "ai_shatang",
                "genshin_klee2",
                "genshin_kirara",
                "ai_kaiya",
                "oversea_male1",
                "ai_chenjiahao_712",
                "girlfriend_4_speech02",
                "chat1_female_new-3",
                "chat_0407_5-1",
                "cartoon-boy-07",
                "uk_boy1",
                "cartoon-girl-01",
                "PeppaPig_platform",
                "ai_huangzhong_712",
                "ai_huangyaoshi_712",
                "ai_laoguowang_712",
                "chengshu_jiejie",
                "you_pingjing",
                "calm_story1",
                "uk_man2",
                "laopopo_speech02",
                "heainainai_speech02",
            ],
            "default": "genshin_klee2",
        },
        {
            "key": "voice_speed",
            "type": "number",
            "description": "Speech rate for Text to Video generation",
            "minimum": 0.8,
            "maximum": 2,
            "default": 1,
        },
        {
            "key": "voice_language",
            "type": "string",
            "description": "The voice language corresponding to the Voice ID",
            "enum": ["zh", "en"],
            "default": "en",
        },
    ],

    # kwaivgi/kling-lipsync/audio-to-video (AtlasCloud)
    # Basic fields: model, audio, video. No additional advanced controls.
    "kwaivgi/kling-lipsync/audio-to-video": [],

    # kwaivgi/kling-v3.0-pro/text-to-video (AtlasCloud)
    # Basic fields: model, prompt. Advanced: aspect_ratio, cfg_scale,
    # duration, negative_prompt, sound.
    "kwaivgi/kling-v3.0-pro/text-to-video": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated video.",
            "enum": ["16:9", "9:16", "1:1"],
            "default": "16:9",
        },
        {
            "key": "cfg_scale",
            "type": "number",
            "description": (
                "Flexibility in video generation; The higher the value, the "
                "lower the model's degree of flexibility, and the stronger "
                "the relevance to the user's prompt."
            ),
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "sound",
            "type": "boolean",
            "description": "Whether sound is generated simultaneously when generating a video.",
            "default": False,
        },
    ],

    # kwaivgi/kling-v3.0-pro/image-to-video (AtlasCloud)
    # Basic fields: model, prompt, image. Advanced: cfg_scale, duration,
    # end_image, negative_prompt, sound.
    "kwaivgi/kling-v3.0-pro/image-to-video": [
        {
            "key": "cfg_scale",
            "type": "number",
            "description": (
                "Flexibility in video generation; The higher the value, the "
                "lower the model's degree of flexibility, and the stronger "
                "the relevance to the user's prompt."
            ),
            "minimum": 0,
            "maximum": 1,
            "default": 0.5,
        },
        {
            "key": "duration",
            "type": "integer",
            "description": "The duration of the generated media in seconds.",
            "enum": [5, 10],
            "default": 5,
        },
        {
            "key": "end_image",
            "type": "string",
            "description": "URL of the ending image.",
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "The negative prompt for the generation.",
        },
        {
            "key": "sound",
            "type": "boolean",
            "description": "Whether sound is generated simultaneously when generating a video.",
            "default": False,
        },
    ],
}


def get_video_model_advanced_params(provider_id: str, model_id: str) -> List[Dict[str, Any]]:
    """Return static advanced parameters for a given video model.

    This helper is intentionally fast and avoids any external network
    calls so it can be safely used inside /v1/video/providers.
    """
    base = (model_id or "").split(":", 1)[0].strip()
    if not base:
        return []

    try:
        if provider_id == "replicate":
            return REPLICATE_VIDEO_MODEL_ADVANCED_PARAMS.get(base, [])
        if provider_id == "atlascloud":
            base = {
                "atlascloud/sedeo-2.0": "bytedance/seedance-2.0",
                "bytedance/seedance-2.0/text-to-video": "bytedance/seedance-2.0",
                "bytedance/seedance-2.0/image-to-video": "bytedance/seedance-2.0",
                "bytedance/seedance-2.0/reference-to-video": "bytedance/seedance-2.0",
                "atlascloud/sedeo-2.0-fast": "bytedance/seedance-2.0-fast",
                "bytedance/seedance-2.0-fast/text-to-video": "bytedance/seedance-2.0-fast",
                "bytedance/seedance-2.0-fast/image-to-video": "bytedance/seedance-2.0-fast",
                "bytedance/seedance-2.0-fast/reference-to-video": "bytedance/seedance-2.0-fast",
            }.get(base, base)
            return ATLASCLOUD_VIDEO_MODEL_ADVANCED_PARAMS.get(base, [])
    except Exception:
        return []

    return []
