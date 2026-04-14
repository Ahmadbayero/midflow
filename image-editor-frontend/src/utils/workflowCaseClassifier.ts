import type { Step } from '@/types/workflow';
import type { WorkflowStepKind } from '@/services/workflowService';

// Stable identifiers for the subset of compiler-supported workflow cases
export type WorkflowCaseId =
  | 'IMAGE_GENERATE_STYLE'
  | 'IMAGE_STYLE_ONLY'
  | 'IMAGE_GENERATE_BLEND'
  | 'IMAGE_UPSCALE_ONLY'
  | 'IMAGE_GENERATE_UPSCALE'
  | 'IMAGE_GENERATE_ONLY'
  | 'MIXED_GENERATE_STYLE_VIDEO_GENERATE'
  | 'MIXED_GENERATE_STYLE_VIDEO_STYLE'
  | 'MIXED_STYLE_VIDEO_GENERATE'
  | 'MIXED_GENERATE_BLEND_VIDEO_GENERATE'
  | 'MIXED_GENERATE_BLEND_VIDEO_STYLE'
  | 'MIXED_GENERATE_VIDEO_GENERATE'
  | 'MIXED_GENERATE_VIDEO_STYLE_EXPLAINER_A'
  | 'MIXED_STYLE_VIDEO_STYLE'
  | 'MIXED_GENERATE_TTS_VIDEO_STYLE_EXPLAINER_B'
  | 'VIDEO_GENERATE_ONLY'
  | 'VIDEO_STYLE_ONLY'
  | 'VIDEO_AUTO_CAPTION_ONLY'
  | 'AUDIO_TTS_ONLY';

export function inferWorkflowStepKind(
  step: Step,
  index: number,
  sourceSteps: Step[],
): WorkflowStepKind {
  const title = (step.title || '').toLowerCase();
  const desc = (step.description || '').toLowerCase();
  const idLower = (step.id || '').toLowerCase();
  const hasUploadBefore = sourceSteps.slice(0, index).some((s) => s.component_type === 'upload');

  if (step.component_type === 'upload') return 'upload';
  if (step.component_type === 'download' || title.includes('download')) return 'download';
  if (step.requires_editor_input) return 'custom_tool';

  const paramKeys = Array.isArray(step.required_parameters)
    ? (step.required_parameters as any[]).map((p) => String((p as any)?.key || ''))
    : [];

  if (
    step.component_type === 'button_action' &&
    paramKeys.includes('max_scenes') &&
    (paramKeys.includes('brand_description') || paramKeys.includes('target_audience'))
  ) {
    return 'analyze_video';
  }

  // Audio / TTS detection: presence of voice_id + text parameters
  if (
    step.component_type === 'button_action' &&
    paramKeys.includes('voice_id') &&
    paramKeys.includes('text')
  ) {
    return 'tts';
  }

  // Auto-caption detection: video button actions mentioning captions/subtitles
  if (step.component_type === 'button_action') {
    const looksLikeAutoCaption =
      title.includes('auto caption') ||
      title.includes('auto-caption') ||
      title.includes('subtitles') ||
      title.includes('subtitle') ||
      desc.includes('auto caption') ||
      desc.includes('auto-caption') ||
      desc.includes('subtitles') ||
      desc.includes('subtitle');
    if (looksLikeAutoCaption) {
      return 'auto_caption';
    }
  }

  // Video button actions: classify as generate vs style based on uploads and titles
  if (step.component_type === 'button_action' && step.media_type === 'video') {
    const isCharacterReplacement =
      title.includes('character replacement') ||
      idLower.includes('video_character_replace') ||
      desc.includes('character replacement');

    if (isCharacterReplacement) {
      return 'video_style';
    }

    return hasUploadBefore ? 'video_style' : 'video_generate';
  }

  if (step.component_type === 'button_action') {
    const hasImagePromptSchema =
      paramKeys.includes('provider_id') &&
      paramKeys.includes('model_id') &&
      paramKeys.includes('prompt') &&
      step.media_type !== 'video';
    const looksLikeGenerate =
      title.includes('generate image') ||
      title.includes('generate images') ||
      title.includes('create image') ||
      title.includes('text to image') ||
      title.includes('generate') ||
      desc.includes('generate') ||
      desc.includes('create') ||
      idLower.includes('generate');

    if (looksLikeGenerate || (hasImagePromptSchema && idLower.includes('generate'))) {
      return 'generate';
    }

    if (
      title.includes('remove background') ||
      title.includes('remove object') ||
      title.includes('erase') ||
      desc.includes('remove unwanted')
    ) {
      return 'custom_tool';
    }

    if (
      title.includes('upscale') ||
      desc.includes('upscale') ||
      (desc.includes('enhance') && desc.includes('resolution'))
    ) {
      return 'upscale';
    }

    if (title.includes('blend') || desc.includes('blend') || desc.includes('composite')) {
      return 'blend';
    }

    const looksLikeStyle =
      title.includes('apply styles') ||
      title.includes('style') ||
      desc.includes('style') ||
      idLower.includes('style');

    if (looksLikeStyle) {
      return 'style';
    }

    if (hasImagePromptSchema && !looksLikeStyle) {
      return 'generate';
    }

    return hasUploadBefore ? 'style' : 'generate';
  }

  return 'custom_tool';
}

export function classifyWorkflowCaseFromSteps(steps: Step[]): WorkflowCaseId | null {
  if (!Array.isArray(steps) || steps.length === 0) return null;

  const sourceSteps = (steps || []).filter((s) => {
    const t = (s.title || '').toLowerCase();
    if (t.includes('execute workflow') || t === 'execute') return false;
    return true;
  });

  if (sourceSteps.length === 0) return null;

  const counts: Partial<Record<WorkflowStepKind, number>> = {};

  sourceSteps.forEach((step, index) => {
    const kind = inferWorkflowStepKind(step, index, sourceSteps);
    const prev = counts[kind] || 0;
    counts[kind] = prev + 1;
  });

  const hasKind = (k: WorkflowStepKind): boolean => (counts[k] || 0) > 0;

  const hasUpload = hasKind('upload');
  const hasGenerate = hasKind('generate');
  const hasStyle = hasKind('style');
  const hasBlend = hasKind('blend');
  const hasUpscale = hasKind('upscale');
  const hasVideoGenerate = hasKind('video_generate');
  const hasVideoStyle = hasKind('video_style');
  const hasAutoCaption = hasKind('auto_caption');
  const hasTts = hasKind('tts');

  const hasVideoOrAudioCore = hasVideoGenerate || hasVideoStyle || hasAutoCaption || hasTts;

  const singletonKinds: WorkflowStepKind[] = [
    'generate',
    'style',
    'blend',
    'upscale',
    'video_generate',
    'video_style',
    'auto_caption',
    'tts',
    'download',
  ];

  for (const k of singletonKinds) {
    if ((counts[k] || 0) > 1) {
      return null;
    }
  }

  if (!hasVideoOrAudioCore) {
    if (
      hasGenerate &&
      hasStyle &&
      !hasBlend &&
      !hasUpscale
    ) {
      return 'IMAGE_GENERATE_STYLE';
    }

    if (
      hasGenerate &&
      hasBlend &&
      !hasStyle &&
      !hasUpscale
    ) {
      return 'IMAGE_GENERATE_BLEND';
    }

    if (
      hasGenerate &&
      hasUpscale &&
      !hasStyle &&
      !hasBlend
    ) {
      return 'IMAGE_GENERATE_UPSCALE';
    }

    if (
      hasStyle &&
      !hasGenerate &&
      !hasBlend &&
      !hasUpscale
    ) {
      return 'IMAGE_STYLE_ONLY';
    }

    if (
      hasUpscale &&
      !hasGenerate &&
      !hasStyle &&
      !hasBlend
    ) {
      return 'IMAGE_UPSCALE_ONLY';
    }

    if (
      hasGenerate &&
      !hasStyle &&
      !hasBlend &&
      !hasUpscale &&
      !hasUpload
    ) {
      return 'IMAGE_GENERATE_ONLY';
    }

    return null;
  }

  if (
    hasGenerate &&
    hasTts &&
    hasVideoStyle &&
    !hasUpload &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate &&
    !hasAutoCaption
  ) {
    return 'MIXED_GENERATE_TTS_VIDEO_STYLE_EXPLAINER_B';
  }

  if (
    hasGenerate &&
    hasStyle &&
    hasVideoGenerate &&
    !hasUpload &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoStyle &&
    !hasTts
  ) {
    return 'MIXED_GENERATE_STYLE_VIDEO_GENERATE';
  }

  if (
    hasGenerate &&
    hasStyle &&
    hasVideoStyle &&
    !hasUpload &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate
  ) {
    return 'MIXED_GENERATE_STYLE_VIDEO_STYLE';
  }

  if (
    hasStyle &&
    hasVideoGenerate &&
    !hasGenerate &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoStyle &&
    !hasTts
  ) {
    return 'MIXED_STYLE_VIDEO_GENERATE';
  }

  if (
    hasGenerate &&
    hasBlend &&
    hasVideoGenerate &&
    !hasStyle &&
    !hasUpscale &&
    !hasVideoStyle
  ) {
    return 'MIXED_GENERATE_BLEND_VIDEO_GENERATE';
  }

  if (
    hasGenerate &&
    hasBlend &&
    hasVideoStyle &&
    !hasStyle &&
    !hasUpscale &&
    !hasVideoGenerate
  ) {
    return 'MIXED_GENERATE_BLEND_VIDEO_STYLE';
  }

  if (
    hasGenerate &&
    hasVideoGenerate &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoStyle
  ) {
    return 'MIXED_GENERATE_VIDEO_GENERATE';
  }

  if (
    hasGenerate &&
    hasVideoStyle &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate
  ) {
    return 'MIXED_GENERATE_VIDEO_STYLE_EXPLAINER_A';
  }

  if (
    hasStyle &&
    hasVideoStyle &&
    !hasGenerate &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate &&
    !hasAutoCaption &&
    !hasTts
  ) {
    return 'MIXED_STYLE_VIDEO_STYLE';
  }

  if (
    hasVideoGenerate &&
    !hasGenerate &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoStyle &&
    !hasAutoCaption &&
    !hasTts
  ) {
    return 'VIDEO_GENERATE_ONLY';
  }

  if (
    hasVideoStyle &&
    !hasGenerate &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate &&
    !hasAutoCaption &&
    !hasTts
  ) {
    return 'VIDEO_STYLE_ONLY';
  }

  if (
    hasAutoCaption &&
    !hasGenerate &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate &&
    !hasVideoStyle &&
    !hasTts
  ) {
    return 'VIDEO_AUTO_CAPTION_ONLY';
  }

  if (
    hasTts &&
    !hasGenerate &&
    !hasStyle &&
    !hasBlend &&
    !hasUpscale &&
    !hasVideoGenerate &&
    !hasVideoStyle &&
    !hasAutoCaption
  ) {
    return 'AUDIO_TTS_ONLY';
  }

  return null;
}
