from __future__ import annotations

from typing import Any, Dict, List

_ATLASCLOUD_IMAGE_MODEL_ALIASES: Dict[str, str] = {
    "atlascloud/qwen-image/edit-plus": "alibaba/qwen-image/edit-plus",
    "alibaba/qwen-image/edit-plus-20251215": "alibaba/qwen-image/edit-plus",
}

# Static registry of advanced (non-basic) input parameters for image
# models. Basic fields like prompt / model / image / images / last_image
# are intentionally omitted so the UI can surface the remaining fields
# as "advanced" controls.

# Advanced params for Replicate-hosted image models
REPLICATE_IMAGE_MODEL_ADVANCED_PARAMS: Dict[str, List[Dict[str, Any]]] = {
    # google/nano-banana-pro (Replicate)
    # Source: model's Input schema. We exclude "prompt" and
    # "image_input" from advanced controls.
    "google/nano-banana-pro": [
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution of the generated image",
            "enum": ["1K", "2K", "4K"],
            "default": "2K",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the generated image",
            "enum": [
                "match_input_image",
                "1:1",
                "2:3",
                "3:2",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
            "default": "match_input_image",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output image",
            "enum": ["jpg", "png"],
            "default": "jpg",
        },
        {
            "key": "safety_filter_level",
            "type": "string",
            "description": (
                "block_low_and_above is strictest, block_medium_and_above "
                "blocks some prompts, block_only_high is most permissive but "
                "some prompts will still be blocked"
            ),
            "enum": [
                "block_low_and_above",
                "block_medium_and_above",
                "block_only_high",
            ],
            "default": "block_only_high",
        },
    ],
    "google/nano-banana-2": [
        {
            "key": "resolution",
            "type": "string",
            "description": "Resolution of the generated image. Higher resolutions take longer to generate.",
            "enum": ["1K", "2K", "4K"],
            "default": "1K",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the generated image",
            "enum": [
                "match_input_image",
                "1:1",
                "1:4",
                "1:8",
                "2:3",
                "3:2",
                "3:4",
                "4:1",
                "4:3",
                "4:5",
                "5:4",
                "8:1",
                "9:16",
                "16:9",
                "21:9",
            ],
            "default": "match_input_image",
        },
        {
            "key": "google_search",
            "type": "boolean",
            "description": "Use Google Web Search grounding to generate images based on real-time information (e.g. weather, sports scores, recent events).",
            "default": False,
        },
        {
            "key": "image_search",
            "type": "boolean",
            "description": "Use Google Image Search grounding to find web images as visual context for generation. When enabled, web search is also used automatically.",
            "default": False,
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output image",
            "enum": ["jpg", "png"],
            "default": "jpg",
        },
    ],

    "philz1337x/clarity-upscaler": [
        {
            "key": "mask",
            "type": "string",
            "description": "Mask image to mark areas that should be preserved during upscaling",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Leave blank to randomize the seed",
            "default": 1337,
        },
        {
            "key": "prompt",
            "type": "string",
            "description": "Prompt",
            "default": "masterpiece, best quality, highres, <lora:more_details:0.5> <lora:SDXLrender_v2.0:1>",
        },
        {
            "key": "dynamic",
            "type": "number",
            "description": "HDR, try from 3 - 9",
            "default": 6,
            "minimum": 1,
            "maximum": 50,
        },
        {
            "key": "handfix",
            "type": "string",
            "description": "Use clarity to fix hands in the image",
            "enum": ["disabled", "hands_only", "image_and_hands"],
            "default": "disabled",
        },
        {
            "key": "pattern",
            "type": "boolean",
            "description": "Upscale a pattern with seamless tiling",
            "default": False,
        },
        {
            "key": "sharpen",
            "type": "number",
            "description": "Sharpen the image after upscaling. The higher the value, the more sharpening is applied. 0 for no sharpening",
            "default": 0,
            "minimum": 0,
            "maximum": 10,
        },
        {
            "key": "sd_model",
            "type": "string",
            "description": "Stable Diffusion model checkpoint",
            "enum": [
                "epicrealism_naturalSinRC1VAE.safetensors [84d76a0328]",
                "juggernaut_reborn.safetensors [338b85bc4f]",
                "flat2DAnimerge_v45Sharp.safetensors",
            ],
            "default": "juggernaut_reborn.safetensors [338b85bc4f]",
        },
        {
            "key": "scheduler",
            "type": "string",
            "description": "scheduler",
            "enum": [
                "DPM++ 2M Karras",
                "DPM++ SDE Karras",
                "DPM++ 2M SDE Exponential",
                "DPM++ 2M SDE Karras",
                "Euler a",
                "Euler",
                "LMS",
                "Heun",
                "DPM2",
                "DPM2 a",
                "DPM++ 2S a",
                "DPM++ 2M",
                "DPM++ SDE",
                "DPM++ 2M SDE",
                "DPM++ 2M SDE Heun",
                "DPM++ 2M SDE Heun Karras",
                "DPM++ 2M SDE Heun Exponential",
                "DPM++ 3M SDE",
                "DPM++ 3M SDE Karras",
                "DPM++ 3M SDE Exponential",
                "DPM fast",
                "DPM adaptive",
                "LMS Karras",
                "DPM2 Karras",
                "DPM2 a Karras",
                "DPM++ 2S a Karras",
                "Restart",
                "DDIM",
                "PLMS",
                "UniPC",
            ],
            "default": "DPM++ 3M SDE Karras",
        },
        {
            "key": "creativity",
            "type": "number",
            "description": "Creativity, try from 0.3 - 0.9",
            "default": 0.35,
            "minimum": 0,
            "maximum": 1,
        },
        {
            "key": "lora_links",
            "type": "string",
            "description": "Link to a lora file you want to use in your upscaling. Multiple links possible, seperated by comma",
            "default": "",
        },
        {
            "key": "downscaling",
            "type": "boolean",
            "description": "Downscale the image before upscaling. Can improve quality and speed for images with high resolution but lower quality",
            "default": False,
        },
        {
            "key": "resemblance",
            "type": "number",
            "description": "Resemblance, try from 0.3 - 1.6",
            "default": 0.6,
            "minimum": 0,
            "maximum": 3,
        },
        {
            "key": "scale_factor",
            "type": "number",
            "description": "Scale factor",
            "default": 2,
        },
        {
            "key": "tiling_width",
            "type": "integer",
            "description": "Fractality, set lower tile width for a high Fractality",
            "enum": [16, 32, 48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224, 240, 256],
            "default": 112,
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output images",
            "enum": ["webp", "jpg", "png"],
            "default": "png",
        },
        {
            "key": "tiling_height",
            "type": "integer",
            "description": "Fractality, set lower tile height for a high Fractality",
            "enum": [16, 32, 48, 64, 80, 96, 112, 128, 144, 160, 176, 192, 208, 224, 240, 256],
            "default": 144,
        },
        {
            "key": "custom_sd_model",
            "type": "string",
            "default": "",
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative Prompt",
            "default": "(worst quality, low quality, normal quality:2) JuggernautNegative-neg",
        },
        {
            "key": "num_inference_steps",
            "type": "integer",
            "description": "Number of denoising steps",
            "default": 18,
            "minimum": 1,
            "maximum": 100,
        },
        {
            "key": "downscaling_resolution",
            "type": "integer",
            "description": "Downscaling resolution",
            "default": 768,
        },
    ],

    "nightmareai/real-esrgan": [
        {
            "key": "scale",
            "type": "number",
            "description": "Factor to scale image by",
            "default": 4,
            "minimum": 0,
            "maximum": 10,
        },
        {
            "key": "face_enhance",
            "type": "boolean",
            "description": "Run GFPGAN face enhancement along with upscaling",
            "default": False,
        },
    ],

    # bytedance/seedream-4.5 (Replicate)
    # We treat prompt and image_input as basic inputs. Advanced controls:
    # size, width, height, max_images, aspect_ratio, sequential_image_generation.
    "bytedance/seedream-4.5": [
        {
            "key": "size",
            "type": "string",
            "description": (
                "Image resolution: 2K (2048px), 4K (4096px), or 'custom' for specific "
                "dimensions. 1K resolution is not supported in Seedream 4.5."
            ),
            "enum": ["2K", "4K", "custom"],
            "default": "2K",
        },
        {
            "key": "width",
            "type": "integer",
            "description": (
                "Custom image width (only used when size='custom'). Range: 1024-4096 pixels."
            ),
            "minimum": 1024,
            "maximum": 4096,
            "default": 2048,
        },
        {
            "key": "height",
            "type": "integer",
            "description": (
                "Custom image height (only used when size='custom'). Range: 1024-4096 pixels."
            ),
            "minimum": 1024,
            "maximum": 4096,
            "default": 2048,
        },
        {
            "key": "max_images",
            "type": "integer",
            "description": (
                "Maximum number of images to generate when sequential_image_generation="
                "'auto'. Total images (input + generated) cannot exceed 15."
            ),
            "minimum": 1,
            "maximum": 15,
            "default": 1,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Image aspect ratio. Only used when size is not 'custom'. Use "
                "'match_input_image' to match the input image's aspect ratio."
            ),
            "enum": [
                "match_input_image",
                "1:1",
                "4:3",
                "3:4",
                "16:9",
                "9:16",
                "3:2",
                "2:3",
                "21:9",
            ],
            "default": "match_input_image",
        },
        {
            "key": "sequential_image_generation",
            "type": "string",
            "description": (
                "Group image generation mode. 'disabled' generates a single image; "
                "'auto' lets the model decide whether to generate multiple related "
                "images (e.g., story scenes, character variations)."
            ),
            "enum": ["disabled", "auto"],
            "default": "disabled",
        },
    ],

    # qwen/qwen-image-edit-plus (Replicate)
    # Prompt and image are basic. Advanced controls include seed, go_fast,
    # aspect_ratio, output_format, output_quality, disable_safety_checker.
    "qwen/qwen-image-edit-plus": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "go_fast",
            "type": "boolean",
            "description": "Run faster predictions with additional optimizations.",
            "default": True,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio for the generated image.",
            "enum": [
                "1:1",
                "16:9",
                "9:16",
                "4:3",
                "3:4",
                "match_input_image",
            ],
            "default": "match_input_image",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output images.",
            "enum": ["webp", "jpg", "png"],
            "default": "webp",
        },
        {
            "key": "output_quality",
            "type": "integer",
            "description": (
                "Quality when saving the output images, from 0 to 100. Not "
                "relevant for .png outputs."
            ),
            "minimum": 0,
            "maximum": 100,
            "default": 95,
        },
        {
            "key": "disable_safety_checker",
            "type": "boolean",
            "description": "Disable safety checker for generated images.",
            "default": False,
        },
    ],

    # qwen/qwen-image (Replicate)
    # Prompt and image are basic. The rest are advanced controls.
    "qwen/qwen-image": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "go_fast",
            "type": "boolean",
            "description": "Run faster predictions with additional optimizations.",
            "default": True,
        },
        {
            "key": "guidance",
            "type": "number",
            "description": (
                "Guidance for generated image. Lower values can give more realistic "
                "images. Good values to try are 2–3.5."
            ),
            "minimum": 0,
            "maximum": 10,
            "default": 3,
        },
        {
            "key": "strength",
            "type": "number",
            "description": "Strength for img2img pipeline.",
            "minimum": 0,
            "maximum": 1,
            "default": 0.9,
        },
        {
            "key": "image_size",
            "type": "string",
            "description": "Image size for the generated image.",
            "enum": ["optimize_for_quality", "optimize_for_speed"],
            "default": "optimize_for_quality",
        },
        {
            "key": "lora_scale",
            "type": "number",
            "description": "Determines how strongly the main LoRA should be applied.",
            "default": 1,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio for the generated image.",
            "enum": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
            "default": "16:9",
        },
        {
            "key": "lora_weights",
            "type": "string",
            "description": (
                "URL to main LoRA weights. Supports .safetensors, tar, and zip URLs."
            ),
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output images.",
            "enum": ["webp", "jpg", "png"],
            "default": "webp",
        },
        {
            "key": "enhance_prompt",
            "type": "boolean",
            "description": "Enhance the prompt with positive magic.",
            "default": False,
        },
        {
            "key": "output_quality",
            "type": "integer",
            "description": (
                "Quality when saving the output images, from 0 to 100. Not "
                "relevant for .png outputs."
            ),
            "minimum": 0,
            "maximum": 100,
            "default": 80,
        },
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for generated image.",
            "default": " ",
        },
        {
            "key": "extra_lora_scale",
            "type": "array",
            "description": (
                "Scales for additional LoRAs as an array of numbers. Must match "
                "the number of weights in extra_lora_weights."
            ),
        },
        {
            "key": "extra_lora_weights",
            "type": "array",
            "description": (
                "Additional LoRA weights as an array of URLs. Same formats as "
                "lora_weights (e.g. safetensors, tar.gz, zip)."
            ),
        },
        {
            "key": "num_inference_steps",
            "type": "integer",
            "description": (
                "Number of denoising steps. Recommended range is 28–50. Lower "
                "values produce lower quality outputs, faster."
            ),
            "minimum": 1,
            "maximum": 50,
            "default": 30,
        },
        {
            "key": "disable_safety_checker",
            "type": "boolean",
            "description": "Disable safety checker for generated images.",
            "default": False,
        },
    ],

    # black-forest-labs/flux-2-pro (Replicate)
    # Prompt and input_images are treated as basic. Advanced controls:
    # seed, width, height, resolution, aspect_ratio, output_format,
    # output_quality, safety_tolerance.
    "black-forest-labs/flux-2-pro": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "width",
            "type": "integer",
            "description": (
                "Width of the generated image. Only used when aspect_ratio='custom'. "
                "Must be a multiple of 32."
            ),
            "minimum": 256,
            "maximum": 2048,
        },
        {
            "key": "height",
            "type": "integer",
            "description": (
                "Height of the generated image. Only used when aspect_ratio='custom'. "
                "Must be a multiple of 32."
            ),
            "minimum": 256,
            "maximum": 2048,
        },
        {
            "key": "resolution",
            "type": "string",
            "description": (
                "Resolution in megapixels. Up to 4 MP is possible, but 2 MP or below "
                "is recommended."
            ),
            "enum": [
                "match_input_image",
                "0.5 MP",
                "1 MP",
                "2 MP",
                "4 MP",
            ],
            "default": "1 MP",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio for the generated image.",
            "enum": [
                "match_input_image",
                "custom",
                "1:1",
                "16:9",
                "3:2",
                "2:3",
                "4:5",
                "5:4",
                "9:16",
                "3:4",
                "4:3",
            ],
            "default": "1:1",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output images.",
            "enum": ["webp", "jpg", "png"],
            "default": "webp",
        },
        {
            "key": "output_quality",
            "type": "integer",
            "description": (
                "Quality when saving the output images, from 0 to 100. Not "
                "relevant for .png outputs."
            ),
            "minimum": 0,
            "maximum": 100,
            "default": 80,
        },
        {
            "key": "safety_tolerance",
            "type": "integer",
            "description": (
                "Safety tolerance, 1 is most strict and 5 is most permissive."
            ),
            "minimum": 1,
            "maximum": 5,
            "default": 2,
        },
    ],

    "openai/gpt-image-2": [
        {
            "key": "quality",
            "type": "string",
            "description": "The quality of the generated image",
            "enum": ["low", "medium", "high", "auto"],
            "default": "auto",
        },
        {
            "key": "background",
            "type": "string",
            "description": "Set whether the background is transparent or opaque or choose automatically",
            "enum": ["auto", "transparent", "opaque"],
            "default": "auto",
        },
        {
            "key": "moderation",
            "type": "string",
            "description": "Content moderation level",
            "enum": ["auto", "low"],
            "default": "auto",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated image",
            "enum": ["1:1", "3:2", "2:3"],
            "default": "1:1",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Output format",
            "enum": ["png", "jpeg", "webp"],
            "default": "webp",
        },
        {
            "key": "number_of_images",
            "type": "integer",
            "description": "Number of images to generate (1-10)",
            "minimum": 1,
            "maximum": 10,
            "default": 1,
        },
        {
            "key": "output_compression",
            "type": "integer",
            "description": "Compression level (0-100%)",
            "minimum": 0,
            "maximum": 100,
            "default": 90,
        },
    ],

    # google/nano-banana (Replicate)
    # Prompt and image_input are basic. Advanced controls: aspect_ratio,
    # output_format.
    "google/nano-banana": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the generated image.",
            "enum": [
                "match_input_image",
                "1:1",
                "2:3",
                "3:2",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
            "default": "match_input_image",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output image.",
            "enum": ["jpg", "png"],
            "default": "jpg",
        },
    ],

    # prunaai/p-image (Replicate)
    # Prompt is basic. Advanced controls include seed, width, height,
    # aspect_ratio, prompt_upsampling, disable_safety_checker.
    "prunaai/p-image": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "width",
            "type": "integer",
            "description": (
                "Width of the generated image. Only used when aspect_ratio='custom'. "
                "Must be a multiple of 16."
            ),
            "minimum": 256,
            "maximum": 1440,
        },
        {
            "key": "height",
            "type": "integer",
            "description": (
                "Height of the generated image. Only used when aspect_ratio='custom'. "
                "Must be a multiple of 16."
            ),
            "minimum": 256,
            "maximum": 1440,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio for the generated image.",
            "enum": [
                "1:1",
                "16:9",
                "9:16",
                "4:3",
                "3:4",
                "3:2",
                "2:3",
                "custom",
            ],
            "default": "16:9",
        },
        {
            "key": "prompt_upsampling",
            "type": "boolean",
            "description": "Upsample the prompt with an LLM.",
            "default": False,
        },
        {
            "key": "disable_safety_checker",
            "type": "boolean",
            "description": "Disable safety checker for generated images.",
            "default": False,
        },
    ],

    # prunaai/p-image-edit (Replicate)
    # Prompt and images are basic. Advanced controls include seed, turbo,
    # aspect_ratio, disable_safety_checker.
    "prunaai/p-image-edit": [
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. Set for reproducible generation.",
        },
        {
            "key": "turbo",
            "type": "boolean",
            "description": (
                "Run the model faster with additional optimizations. For more "
                "complicated tasks it can be useful to turn this off."
            ),
            "default": True,
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": (
                "Aspect ratio for the generated image. 'match_input_image' "
                "matches the first image."
            ),
            "enum": [
                "match_input_image",
                "1:1",
                "16:9",
                "9:16",
                "4:3",
                "3:4",
                "3:2",
                "2:3",
            ],
            "default": "match_input_image",
        },
        {
            "key": "disable_safety_checker",
            "type": "boolean",
            "description": "Disable safety checker for generated images.",
            "default": False,
        },
    ],

    # recraft-ai/recraft-v3 (Replicate)
    # Prompt is basic. Advanced controls include size, style, aspect_ratio.
    "recraft-ai/recraft-v3": [
        {
            "key": "size",
            "type": "string",
            "description": (
                "Width and height of the generated image. Size is ignored if an "
                "aspect ratio is set."
            ),
            "enum": [
                "1024x1024",
                "1365x1024",
                "1024x1365",
                "1536x1024",
                "1024x1536",
                "1820x1024",
                "1024x1820",
                "1024x2048",
                "2048x1024",
                "1434x1024",
                "1024x1434",
                "1024x1280",
                "1280x1024",
                "1024x1707",
                "1707x1024",
            ],
            "default": "1024x1024",
        },
        {
            "key": "style",
            "type": "string",
            "description": "Style of the generated image.",
            "enum": [
                "any",
                "realistic_image",
                "digital_illustration",
                "digital_illustration/pixel_art",
                "digital_illustration/hand_drawn",
                "digital_illustration/grain",
                "digital_illustration/infantile_sketch",
                "digital_illustration/2d_art_poster",
                "digital_illustration/handmade_3d",
                "digital_illustration/hand_drawn_outline",
                "digital_illustration/engraving_color",
                "digital_illustration/2d_art_poster_2",
                "realistic_image/b_and_w",
                "realistic_image/hard_flash",
                "realistic_image/hdr",
                "realistic_image/natural_light",
                "realistic_image/studio_portrait",
                "realistic_image/enterprise",
                "realistic_image/motion_blur",
            ],
            "default": "any",
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "Aspect ratio of the generated image.",
            "enum": [
                "Not set",
                "1:1",
                "4:3",
                "3:4",
                "3:2",
                "2:3",
                "16:9",
                "9:16",
                "1:2",
                "2:1",
                "7:5",
                "5:7",
                "4:5",
                "5:4",
                "3:5",
                "5:3",
            ],
            "default": "Not set",
        },
    ],
}


# Advanced params for AtlasCloud-hosted image models
ATLASCLOUD_IMAGE_MODEL_ADVANCED_PARAMS: Dict[str, List[Dict[str, Any]]] = {
    # google/nano-banana-pro/edit-ultra (AtlasCloud)
    # Based on the Input schema for google/nano-banana-pro/edit. We
    # treat model / prompt / images as basic and expose aspect_ratio,
    # resolution and output_format as advanced controls.
    "google/nano-banana-pro/edit": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "1:1",
                "3:2",
                "2:3",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the output image.",
            "enum": ["1k", "2k", "4k"],
            "default": "4k",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["png", "jpeg"],
            "default": "png",
        },
    ],
    "google/nano-banana-pro/text-to-image": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "1:1",
                "3:2",
                "2:3",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the output image.",
            "enum": ["1k", "2k", "4k"],
            "default": "4k",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["png", "jpeg"],
            "default": "png",
        },
    ],
    "google/nano-banana-2/edit": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "1:1",
                "3:2",
                "2:3",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the output image.",
            "enum": ["1k", "2k", "4k"],
            "default": "1k",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["png", "jpeg"],
            "default": "png",
        },
    ],
    "google/nano-banana-2/text-to-image": [
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated media.",
            "enum": [
                "1:1",
                "3:2",
                "2:3",
                "3:4",
                "4:3",
                "4:5",
                "5:4",
                "9:16",
                "16:9",
                "21:9",
            ],
        },
        {
            "key": "resolution",
            "type": "string",
            "description": "The resolution of the output image.",
            "enum": ["1k", "2k", "4k"],
            "default": "1k",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["png", "jpeg"],
            "default": "png",
        },
    ],
    "openai/gpt-image-2/text-to-image": [
        {
            "key": "size",
            "type": "string",
            "description": "The size of the generated images.",
            "enum": [
                "1024x768",
                "768x1024",
                "1024x1024",
                "1024x1536",
                "1536x1024",
                "2560x1440",
                "1440x2560",
                "3840x2160",
                "2160x3840",
            ],
            "default": "1024x1024",
        },
        {
            "key": "quality",
            "type": "string",
            "description": "The quality of the generated image.",
            "enum": ["low", "medium", "high"],
            "default": "medium",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["jpeg", "png"],
            "default": "jpeg",
        },
        {
            "key": "moderation",
            "type": "string",
            "description": "Whether to enable content moderation.",
            "default": "low",
        },
    ],
    "openai/gpt-image-2/edit": [
        {
            "key": "size",
            "type": "string",
            "description": "The size of the generated images.",
            "enum": [
                "1024x1024",
                "1024x1536",
                "1536x1024",
                "2048x2048",
                "2048x1152",
                "3840x2160",
                "2160x3840",
            ],
            "default": "1024x1024",
        },
        {
            "key": "quality",
            "type": "string",
            "description": "The quality of the generated image.",
            "enum": ["low", "medium", "high"],
            "default": "medium",
        },
        {
            "key": "output_format",
            "type": "string",
            "description": "The format of the output image.",
            "enum": ["jpeg", "png"],
            "default": "jpeg",
        },
        {
            "key": "moderation",
            "type": "string",
            "description": "Whether to enable content moderation.",
            "default": "low",
        },
    ],
    # bytedance/seedream-v4.5 (AtlasCloud)
    # Prompt and model are basic inputs. We expose size as an advanced
    # control matching the Input schema.
    "bytedance/seedream-v4.5": [
        {
            "key": "size",
            "type": "string",
            "description": (
                "Width and height of the generated image in pixels (e.g. '2048*2048'). "
                "Total pixel value range: [2560*1440, 4096*4096]."
            ),
            "default": "2048*2048",
        },
    ],
    # bytedance/seedream-v4.5/edit (AtlasCloud)
    # model / prompt / images are basic; size is exposed as advanced.
    "bytedance/seedream-v4.5/edit": [
        {
            "key": "size",
            "type": "string",
            "description": (
                "Width and height of the generated image in pixels (e.g. '2048*2048'). "
                "Total pixel value range: [2560*1440, 4096*4096]."
            ),
            "default": "2048*2048",
        },
    ],
    # alibaba/qwen-image/text-to-image-max (AtlasCloud)
    # model / prompt are basic. Advanced controls include negative_prompt,
    # enable_prompt_expansion, size, num_images, seed.
    "alibaba/qwen-image/text-to-image-max": [
        {
            "key": "negative_prompt",
            "type": "string",
            "description": "Negative prompt for the generation.",
        },
        {
            "key": "enable_prompt_expansion",
            "type": "boolean",
            "description": "Enable the prompt optimizer.",
            "default": False,
        },
        {
            "key": "size",
            "type": "string",
            "description": "Size of the generated image in pixels (width*height).",
            "enum": [
                "1664*928",
                "1472*1104",
                "1328*1328",
                "1104*1472",
                "928*1664",
            ],
            "default": "1664*928",
        },
        {
            "key": "num_images",
            "type": "integer",
            "description": "Number of images to generate.",
            "minimum": 1,
            "maximum": 1,
            "default": 1,
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. -1 uses a random seed.",
            "default": -1,
        },
    ],
    # alibaba/qwen-image/edit-plus (AtlasCloud)
    # model / prompt / images are basic. Advanced controls: output_format, seed.
    "alibaba/qwen-image/edit-plus": [
        {
            "key": "output_format",
            "type": "string",
            "description": "Format of the output image.",
            "enum": ["jpeg", "png", "webp"],
            "default": "jpeg",
        },
        {
            "key": "seed",
            "type": "integer",
            "description": "Random seed. -1 uses a random seed.",
            "default": -1,
        },
    ],
    # recraft-ai/recraft-v3 (AtlasCloud)
    # model / prompt are basic. Advanced controls: style, aspect_ratio.
    "recraft-ai/recraft-v3": [
        {
            "key": "style",
            "type": "string",
            "description": "Style of the generated image.",
            "enum": [
                "realistic_image",
                "digital_illustration",
                "digital_illustration/pixel_art",
                "digital_illustration/hand_drawn",
                "digital_illustration/grain",
                "digital_illustration/infantile_sketch",
                "digital_illustration/2d_art_poster",
                "digital_illustration/handmade_3d",
                "digital_illustration/hand_drawn_outline",
                "digital_illustration/engraving_color",
                "digital_illustration/2d_art_poster_2",
                "realistic_image/b_and_w",
                "realistic_image/hard_flash",
                "realistic_image/hdr",
                "realistic_image/natural_light",
                "realistic_image/studio_portrait",
                "realistic_image/enterprise",
                "realistic_image/motion_blur",
            ],
        },
        {
            "key": "aspect_ratio",
            "type": "string",
            "description": "The aspect ratio of the generated image.",
            "enum": ["1:1", "16:9", "9:16", "4:3", "3:4"],
            "default": "1:1",
        },
    ],
}


def get_image_model_advanced_params(provider_id: str, model_id: str) -> List[Dict[str, Any]]:
    """Return static advanced parameters for a given image model.

    This helper is intentionally fast and avoids any external network
    calls so it can be safely used inside /v1/image/providers.
    """
    base = (model_id or "").split(":", 1)[0].strip()
    if not base:
        return []

    try:
        if provider_id == "replicate":
            return REPLICATE_IMAGE_MODEL_ADVANCED_PARAMS.get(base, [])
        if provider_id == "atlascloud":
            base = _ATLASCLOUD_IMAGE_MODEL_ALIASES.get(base, base)
            params = ATLASCLOUD_IMAGE_MODEL_ADVANCED_PARAMS.get(base, [])
            if params:
                return params
            return []
    except Exception:
        return []

    return []
