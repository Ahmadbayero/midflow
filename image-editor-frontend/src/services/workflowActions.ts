import { compileWorkflowSpec, generateWorkflow, saveWorkflow, updateWorkflow } from '@/services/workflowService'
import { getTemplate } from '@/services/templateService'
import { getCanonicalStepDescription, getCanonicalStepTitle } from '@/lib/workflowStepPresentation'
import { getDefaultTtsModelId } from '@/lib/tts/provider'
import type { SavedWorkflow } from '@/services/workflowService'
import type { Step, TemplateVariation, TemplateVariationOverrides } from '@/types/workflow'
import type { WorkflowSpecPayload, WorkflowStepSpecPayload, WorkflowStepKind } from '@/services/workflowService'

type ManualStepKind =
  | 'upload'
  | 'analyze_video'
  | 'chat_agent'
  | 'generate'
  | 'style'
  | 'editor'
  | 'upscale'
  | 'video_generate'
  | 'video_style'
  | 'video_lipsync'
  | 'video_character_replace'
  | 'auto_caption'
  | 'tts'
  | 'download'

export type ManualToolKind = Exclude<ManualStepKind, 'upload' | 'download'>

export interface ManualToolPreset {
  kind: ManualToolKind
  label: string
  description: string
  workflowName: string
  sequence: ManualStepKind[]
}

export const MANUAL_TOOL_PRESETS: ManualToolPreset[] = [
  {
    kind: 'generate',
    label: 'Generate Images',
    description: 'Generate images from text prompts',
    workflowName: 'Generate Images Workflow',
    sequence: ['generate', 'download'],
  },
  // {
  //   kind: 'chat_agent',
  //   label: 'Story Agent',
  //   description: 'Chat with an agent that rewrites downstream story, prompt, and script steps',
  //   workflowName: 'Chat & Story Agent Workflow',
  //   sequence: ['chat_agent', 'generate', 'download'],
  // },
  {
    kind: 'analyze_video',
    label: 'Analyze Reference Media',
    description: 'Analyze reference media and generate prompts for downstream image and video steps',
    workflowName: 'Analyze Reference Media Workflow',
    sequence: ['upload', 'analyze_video', 'generate', 'video_style', 'editor', 'download'],
  },
  {
    kind: 'style',
    label: 'Apply Styles',
    description: 'Apply styles to uploaded or generated images',
    workflowName: 'Stylize Images Workflow',
    sequence: ['upload', 'style', 'download'],
  },
  {
    kind: 'video_generate',
    label: 'Generate Video',
    description: 'Generate videos from text prompts',
    workflowName: 'Generate Video Workflow',
    sequence: ['video_generate', 'download'],
  },
  {
    kind: 'video_style',
    label: 'Style Video',
    description: 'Stylize or animate video content',
    workflowName: 'Style Video Workflow',
    sequence: ['upload', 'video_style', 'download'],
  },
  {
    kind: 'video_character_replace',
    label: 'Character Replacement',
    description: 'Replace the character in a video',
    workflowName: 'Character Replacement Workflow',
    sequence: ['upload', 'video_character_replace', 'download'],
  },
  {
    kind: 'video_lipsync',
    label: 'Lip Sync Video',
    description: 'Sync lip movements in an uploaded image or video',
    workflowName: 'Lipsync Video Workflow',
    sequence: ['upload', 'video_lipsync', 'download'],
  },
  {
    kind: 'auto_caption',
    label: 'Auto Caption Video',
    description: 'Automatically add captions or subtitles to video',
    workflowName: 'AutoCaption Workflow',
    sequence: ['upload', 'auto_caption', 'download'],
  },
  // {
  //   kind: 'editor',
  //   label: 'Editor',
  //   description: 'Open the editor for selection/mask workflows',
  //   workflowName: 'Editor Workflow',
  //   sequence: ['upload', 'editor', 'download'],
  // },
  {
    kind: 'tts',
    label: 'Generate Voice',
    description: 'Generate voice audio from text',
    workflowName: 'Generate Voice Workflow',
    sequence: ['tts', 'download'],
  },
  {
    kind: 'upscale',
    label: 'Upscale Images',
    description: 'Enhance image resolution',
    workflowName: 'Upscale Images Workflow',
    sequence: ['upload', 'upscale', 'download'],
  },
]

function makeStepId(index: number, kind: ManualStepKind): string {
  return `step_${index + 1}_${kind}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function buildStep(kind: ManualStepKind, id: string, existingSteps: Step[], nextKind?: ManualStepKind): Step {
  if (kind === 'upload') {
    return {
      id,
      title: getCanonicalStepTitle('upload'),
      description: getCanonicalStepDescription('upload'),
      component_type: 'upload',
      required_parameters: [],
      allowed_file_types: ['image', 'video', 'audio'],
      max_files: 8,
      origin: 'manual',
    } as Step
  }

  if (kind === 'generate') {
    return {
      id,
      title: getCanonicalStepTitle('generate'),
      description: getCanonicalStepDescription('generate'),
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'analyze_video') {
    const previousMediaSource = [...existingSteps].reverse().find((st) => st.component_type === 'upload')
    return {
      id,
      title: getCanonicalStepTitle('analyze_video'),
      description: getCanonicalStepDescription('analyze_video'),
      component_type: 'button_action',
      required_parameters: [
        { key: 'brand_description', label: 'Brand & Offer Description', default_value: '' },
        { key: 'target_audience', label: 'Target Audience', default_value: '' },
        { key: 'max_scenes', label: 'Max Scenes', default_value: '20' },
      ],
      media_source_step_id: previousMediaSource ? previousMediaSource.id : undefined,
      origin: 'manual',
    } as Step
  }

  if (kind === 'chat_agent') {
    return {
      id,
      title: getCanonicalStepTitle('chat_agent'),
      description: getCanonicalStepDescription('chat_agent'),
      component_type: 'chat_agent',
      required_parameters: [],
      origin: 'manual',
      chat_messages: [],
      chat_agent_draft: null,
    } as Step
  }

  if (kind === 'style') {
    return {
      id,
      title: getCanonicalStepTitle('style'),
      description: getCanonicalStepDescription('style'),
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'bytedance/seedream-4' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'video_generate') {
    return {
      id,
      title: getCanonicalStepTitle('video_generate'),
      description: getCanonicalStepDescription('video_generate'),
      component_type: 'button_action',
      media_type: 'video',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'google/veo-3.1-fast' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'video_style') {
    return {
      id,
      title: getCanonicalStepTitle('video_style'),
      description: getCanonicalStepDescription('video_style'),
      component_type: 'button_action',
      media_type: 'video',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'wan-video/wan-2.6-i2v' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'video_lipsync') {
    return {
      id,
      title: getCanonicalStepTitle('video_lipsync'),
      description: getCanonicalStepDescription('video_lipsync'),
      component_type: 'button_action',
      media_type: 'video',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'veed/fabric-1.0' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'video_character_replace') {
    return {
      id,
      title: getCanonicalStepTitle('video_character_replace'),
      description: getCanonicalStepDescription('video_character_replace'),
      component_type: 'button_action',
      media_type: 'video',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'kwaivgi/kling-v2.6-motion-control' },
        { key: 'prompt', label: 'Prompt', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'auto_caption') {
    return {
      id,
      title: getCanonicalStepTitle('auto_caption'),
      description: getCanonicalStepDescription('auto_caption'),
      component_type: 'button_action',
      media_type: 'video',
      required_parameters: [
        { key: 'provider_id', label: 'Provider ID', default_value: 'replicate' },
        {
          key: 'model_id',
          label: 'Model ID',
          default_value:
            'shreejalmaharjan-27/tiktok-short-captions:46bf1c12c77ad1782d6f87828d4d8ba4d48646b8e1271b490cb9e95ccdbc4504',
        },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'editor') {
    const previousUpload = [...existingSteps].reverse().find((st) => st.component_type === 'upload')
    return {
      id,
      title: getCanonicalStepTitle('editor'),
      description: getCanonicalStepDescription('editor'),
      component_type: 'button_action',
      required_parameters: [],
      requires_editor_input: true,
      editor_mode: 'foreground_selection',
      editor_prompt: 'Draw a selection around the subject or object to keep or remove.',
      media_source_step_id: previousUpload ? previousUpload.id : undefined,
      origin: 'manual',
    } as Step
  }

  if (kind === 'upscale') {
    return {
      id,
      title: getCanonicalStepTitle('upscale'),
      description: getCanonicalStepDescription('upscale'),
      component_type: 'button_action',
      required_parameters: [
        { key: 'provider_id', label: 'Provider', default_value: 'replicate' },
        { key: 'model_id', label: 'Model', default_value: 'philz1337x/clarity-upscaler' },
      ],
      origin: 'manual',
    } as Step
  }

  if (kind === 'tts') {
    return {
      id,
      title: getCanonicalStepTitle('tts'),
      description: getCanonicalStepDescription('tts'),
      component_type: 'button_action',
      media_type: 'audio',
      required_parameters: [
        { key: 'voice_id', label: 'Voice ID', default_value: '' },
        { key: 'model_id', label: 'Model ID', default_value: getDefaultTtsModelId() },
        { key: 'text', label: 'Script', default_value: '' },
        { key: 'prompt', label: 'Style instructions', default_value: '' },
      ],
      origin: 'manual',
    } as Step
  }

  return {
    id,
    title: getCanonicalStepTitle('download'),
    description: getCanonicalStepDescription('download'),
    component_type: 'download',
    required_parameters: [],
    origin: 'manual',
  } as Step
}

function buildStepsForManualTool(kind: ManualToolKind): { steps: Step[]; workflowName: string } {
  const preset = MANUAL_TOOL_PRESETS.find((item) => item.kind === kind)
  if (!preset) {
    throw new Error(`Unsupported tool preset: ${kind}`)
  }

  const steps: Step[] = []
  preset.sequence.forEach((stepKind, index) => {
    const id = makeStepId(index, stepKind)
    const nextKind = index < preset.sequence.length - 1 ? preset.sequence[index + 1] : undefined
    steps.push(buildStep(stepKind, id, steps, nextKind))
  })

  return { steps, workflowName: preset.workflowName }
}

function inferSpecKindForStep(step: Step, index: number, allSteps: Step[]): WorkflowStepKind {
  const title = (step.title || '').toLowerCase()
  const desc = (step.description || '').toLowerCase()
  const idLower = (step.id || '').toLowerCase()
  const hasUploadBefore = allSteps.slice(0, index).some((s) => s.component_type === 'upload')

  if (step.component_type === 'upload') return 'upload'
  if (step.component_type === 'download' || title.includes('download')) return 'download'
  if (step.component_type === 'chat_agent') return 'custom_tool'

  const paramKeys = Array.isArray(step.required_parameters)
    ? step.required_parameters.map((p) => String(p?.key || ''))
    : []

  if (
    step.component_type === 'button_action' &&
    paramKeys.includes('max_scenes') &&
    (paramKeys.includes('brand_description') || paramKeys.includes('target_audience'))
  ) {
    return 'analyze_video'
  }

  if (step.component_type === 'button_action' && paramKeys.includes('voice_id') && paramKeys.includes('text')) {
    return 'tts'
  }

  if (step.component_type === 'button_action') {
    const looksLikeAutoCaption =
      title.includes('auto caption') ||
      title.includes('auto-caption') ||
      title.includes('subtitles') ||
      title.includes('subtitle') ||
      desc.includes('auto caption') ||
      desc.includes('auto-caption') ||
      desc.includes('subtitles') ||
      desc.includes('subtitle')
    if (looksLikeAutoCaption) return 'auto_caption'
  }

  if (step.component_type === 'button_action' && step.media_type === 'video') {
    const looksLikeVideoStyle =
      title.includes('style video') ||
      title.includes('stylize video') ||
      title.includes('video style') ||
      desc.includes('style video') ||
      desc.includes('stylize video') ||
      desc.includes('video style') ||
      idLower.includes('video_style')
    const looksLikeVideoGenerate =
      title.includes('generate video') ||
      title.includes('create video') ||
      title.includes('text to video') ||
      desc.includes('generate video') ||
      desc.includes('create video') ||
      desc.includes('text prompts') ||
      idLower.includes('video_generate')
    const isCharacterReplacement =
      title.includes('character replacement') ||
      idLower.includes('video_character_replace') ||
      desc.includes('character replacement')
    if (isCharacterReplacement) return 'video_style'
    const looksLikeLipsync =
      title.includes('lip sync') ||
      title.includes('lipsync') ||
      idLower.includes('video_lipsync') ||
      desc.includes('lip sync') ||
      desc.includes('lipsync')
    if (looksLikeLipsync) return 'video_lipsync'
    if (looksLikeVideoStyle) return 'video_style'
    if (looksLikeVideoGenerate) return 'video_generate'
    return hasUploadBefore ? 'video_style' : 'video_generate'
  }

  if (step.component_type === 'button_action') {
    const looksLikeStyle =
      title.includes('apply styles') ||
      title.includes('style') ||
      desc.includes('style') ||
      idLower.includes('style')

    const hasImagePromptSchema =
      paramKeys.includes('provider_id') &&
      paramKeys.includes('model_id') &&
      paramKeys.includes('prompt') &&
      step.media_type !== 'video'
    if (
      title.includes('generate image') ||
      title.includes('generate images') ||
      title.includes('create image') ||
      title.includes('text to image') ||
      title.includes('generate') ||
      desc.includes('generate') ||
      desc.includes('create') ||
      idLower.includes('generate')
    ) {
      if (!looksLikeStyle) {
        return 'generate'
      }
    }

    if (looksLikeStyle) {
      return 'style'
    }

    if (
      title.includes('generate image') ||
      title.includes('generate images') ||
      title.includes('create image') ||
      title.includes('text to image') ||
      title.includes('generate') ||
      desc.includes('generate') ||
      desc.includes('create') ||
      idLower.includes('generate')
    ) {
      return 'generate'
    }

    if (title.includes('upscale') || desc.includes('upscale') || (desc.includes('enhance') && desc.includes('resolution'))) {
      return 'upscale'
    }
    if (title.includes('blend') || desc.includes('blend') || desc.includes('composite')) return 'blend'
    if (hasImagePromptSchema) {
      return 'generate'
    }
    return hasUploadBefore ? 'style' : 'generate'
  }

  return 'custom_tool'
}

function buildWorkflowSpecFromSteps(params: {
  workflowId: string
  workflowName: string
  steps: Step[]
}): WorkflowSpecPayload {
  const specSteps: WorkflowStepSpecPayload[] = []
  const sourceSteps = (params.steps || []).filter((s) => {
    const t = (s.title || '').toLowerCase()
    if (t.includes('execute workflow') || t === 'execute') return false
    return true
  })

  sourceSteps.forEach((step, index) => {
    const kind = inferSpecKindForStep(step, index, sourceSteps)
    const prev = specSteps.length > 0 ? specSteps[specSteps.length - 1] : null
    const input_from = prev && kind !== 'upload' && kind !== 'generate' ? [prev.id] : []

    if (kind === 'upload') {
      specSteps.push({
        id: step.id,
        kind: 'upload',
        title: step.title || getCanonicalStepTitle('upload'),
        description: step.description || getCanonicalStepDescription('upload'),
        input_from: [],
        ui: {
          component_type: 'upload',
          props: {
            max_files: typeof step.max_files === 'number' ? step.max_files : 8,
            allowed_file_types: Array.isArray(step.allowed_file_types) && step.allowed_file_types.length > 0
              ? step.allowed_file_types
              : ['image', 'video', 'audio'],
          },
        },
      })
      return
    }

    if (kind === 'generate') {
      specSteps.push({
        id: step.id,
        kind: 'generate',
        title: step.title || getCanonicalStepTitle('generate'),
        description: step.description || getCanonicalStepDescription('generate'),
        input_from: [],
        tool: {
          name: 'image.gen.text_to_image_batch',
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
            prompt: `\${step.${step.id}.prompt}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Generate images' },
        },
      })
      return
    }

    if (kind === 'analyze_video') {
      specSteps.push({
        id: step.id,
        kind: 'analyze_video',
        title: step.title || getCanonicalStepTitle('analyze_video'),
        description: step.description || getCanonicalStepDescription('analyze_video'),
        input_from,
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Analyze reference' },
        },
      })
      return
    }

    if (kind === 'style') {
      specSteps.push({
        id: step.id,
        kind: 'style',
        title: step.title || getCanonicalStepTitle('style'),
        description: step.description || getCanonicalStepDescription('style'),
        input_from,
        tool: {
          name: 'image.gen.text_to_image_batch',
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
            prompt: `\${step.${step.id}.prompt}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Generate styles' },
        },
      })
      return
    }

    if (kind === 'upscale') {
      specSteps.push({
        id: step.id,
        kind: 'upscale',
        title: step.title || getCanonicalStepTitle('upscale'),
        description: step.description || getCanonicalStepDescription('upscale'),
        input_from,
        tool: {
          name: 'image.gen.upscale_batch',
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Upscale images' },
        },
      })
      return
    }

    if (kind === 'video_generate') {
      const hasUploadBeforeForVideo = sourceSteps.slice(0, index).some((s) => s.component_type === 'upload')
      const videoToolName = hasUploadBeforeForVideo
        ? 'video.gen.image_to_video_batch'
        : 'video.gen.text_to_video_batch'
      specSteps.push({
        id: step.id,
        kind: 'video_generate',
        title: step.title || getCanonicalStepTitle('video_generate'),
        description: step.description || getCanonicalStepDescription('video_generate'),
        input_from: hasUploadBeforeForVideo ? input_from : [],
        tool: {
          name: videoToolName,
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
            prompt: `\${step.${step.id}.prompt}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Generate video' },
        },
      })
      return
    }

    if (kind === 'auto_caption') {
      specSteps.push({
        id: step.id,
        kind: 'auto_caption',
        title: step.title || getCanonicalStepTitle('auto_caption'),
        description: step.description || getCanonicalStepDescription('auto_caption'),
        input_from,
        tool: {
          name: 'video.gen.auto_caption_batch',
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Auto caption video' },
        },
      })
      return
    }

    if (kind === 'video_lipsync') {
      specSteps.push({
        id: step.id,
        kind: 'video_lipsync',
        title: step.title || getCanonicalStepTitle('video_lipsync'),
        description: step.description || getCanonicalStepDescription('video_lipsync'),
        input_from,
        tool: {
          name: 'video.gen.video_lipsync_batch',
          params: {
            provider_id: `\${step.${step.id}.provider_id}`,
            model_id: `\${step.${step.id}.model_id}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Lip sync video' },
        },
      })
      return
    }

    if (kind === 'video_style') {
      const title = (step.title || '').toLowerCase()
      const desc = (step.description || '').toLowerCase()
      const idLower = (step.id || '').toLowerCase()
      const isCharacterReplacement =
        title.includes('character replacement') ||
        idLower.includes('video_character_replace') ||
        desc.includes('character replacement')
      const isLipsyncStep =
        title.includes('lip sync') ||
        title.includes('lipsync') ||
        idLower.includes('video_lipsync') ||
        desc.includes('lip sync') ||
        desc.includes('lipsync')

      const toolName = isCharacterReplacement
        ? 'video.gen.video_to_video_kling_motion'
        : isLipsyncStep
          ? 'video.gen.video_lipsync_batch'
          : 'video.gen.image_to_video_batch'

      specSteps.push({
        id: step.id,
        kind: 'video_style',
        title: step.title || getCanonicalStepTitle('video_style'),
        description: step.description || getCanonicalStepDescription('video_style'),
        input_from,
        tool: {
          name: toolName,
          params: isLipsyncStep
            ? {
                provider_id: `\${step.${step.id}.provider_id}`,
                model_id: `\${step.${step.id}.model_id}`,
              }
            : {
                provider_id: `\${step.${step.id}.provider_id}`,
                model_id: `\${step.${step.id}.model_id}`,
                prompt: `\${step.${step.id}.prompt}`,
              },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: isCharacterReplacement ? 'Character replacement' : isLipsyncStep ? 'Lip sync video' : 'Generate video' },
        },
      })
      return
    }

    if (kind === 'tts') {
      specSteps.push({
        id: step.id,
        kind: 'tts',
        title: step.title || getCanonicalStepTitle('tts'),
        description: step.description || getCanonicalStepDescription('tts'),
        input_from: [],
        tool: {
          name: 'voice.gen.text_to_speech',
          params: {
            voice_id: `\${step.${step.id}.voice_id}`,
            model_id: `\${step.${step.id}.model_id}`,
            text: `\${step.${step.id}.text}`,
            prompt: `\${step.${step.id}.prompt}`,
          },
        },
        ui: {
          component_type: 'button_action',
          props: { button_label: 'Generate audio' },
        },
      })
      return
    }

    if (kind === 'download') {
      specSteps.push({
        id: step.id,
        kind: 'download',
        title: step.title || getCanonicalStepTitle('download'),
        description: step.description || getCanonicalStepDescription('download'),
        input_from,
        ui: {
          component_type: 'download',
          props: {},
        },
      })
      return
    }

    specSteps.push({
      id: step.id,
      kind: 'custom_tool',
      title: step.title || 'Custom step',
      description: step.description || '',
      input_from,
      ui: {
        component_type: step.component_type || 'button_action',
        props: {
          role: step.requires_editor_input ? 'editor' : step.component_type === 'chat_agent' ? 'chat_agent' : undefined,
        },
      },
    })
  })

  return {
    id: params.workflowId,
    name: params.workflowName,
    version: 1,
    steps: specSteps,
  }
}

/**
 * Create a workflow from a freeform task string by generating steps then saving.
 * Returns the saved workflow so callers can decide navigation or further actions.
 */
export async function createWorkflowFromTask(task: string): Promise<SavedWorkflow> {
  const trimmed = task.trim()
  if (!trimmed) throw new Error('Task cannot be empty')

  // 1) Generate steps
  const gen = await generateWorkflow(trimmed)
  if (!gen.success || !gen.steps || gen.steps.length === 0) {
    throw new Error(gen.error || gen.message || 'Failed to generate workflow steps')
  }

  // 2) Save workflow with structured request; uploads are deferred
  const saved = await saveWorkflow({
    name: trimmed,
    request: { user_request: trimmed, refinement_requests: [] },
    steps: gen.steps as Step[],
    graph_spec: gen.graph_spec || {},
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to save workflow')
  return saved
}

/**
 * Create a workflow from a template ID.
 * Fetches the template definition (which mimics a workflow structure) and saves it as a new workflow.
 */
export async function createWorkflowFromTemplate(templateId: string): Promise<SavedWorkflow> {
  // 1) Fetch template data
  const templateData = await getTemplate(templateId)
  
  if (!templateData || !templateData.steps) {
    throw new Error('Invalid template data')
  }

  // 2) Save as new workflow
  // We use the template's title as the workflow name, and its steps/graph_spec
  const saved = await saveWorkflow({
    name: templateData.name || 'Untitled Template Workflow',
    request: { 
      user_request: templateData.name || 'Created from template', 
      refinement_requests: [],
      source_template_id: templateId
    },
    steps: templateData.steps as Step[],
    graph_spec: templateData.graph_spec || {},
    timeline: templateData.timeline || undefined,
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to save workflow from template')
  return saved
}

/**
 * Create a workflow from a specific template variation.
 * This applies any variation-specific overrides on top of the base template steps
 * (titles, descriptions, and required_parameter default values) before saving.
 */
export async function createWorkflowFromTemplateVariation(
  templateId: string,
  variation: TemplateVariation,
): Promise<SavedWorkflow> {
  const baseTemplateId = variation?.base_template_id || templateId

  const templateData = await getTemplate(baseTemplateId)

  if (!templateData || !templateData.steps) {
    throw new Error('Invalid template data')
  }

  const baseSteps = (Array.isArray(templateData.steps) ? templateData.steps : []) as Step[]
  const overrides: TemplateVariationOverrides | undefined = variation?.overrides

  let steps: Step[] = baseSteps

  if (overrides?.steps_full && Array.isArray(overrides.steps_full)) {
    steps = overrides.steps_full as Step[]
  } else if (overrides?.steps) {
    const stepOverrides = overrides.steps
    steps = baseSteps.map((s) => {
      const o = stepOverrides[s.id]
      if (!o) return s
      const next: Step = { ...s }

      if (o.title) next.title = o.title
      if (o.description) next.description = o.description

      if (o.required_parameters && Array.isArray(s.required_parameters)) {
        const rpList = s.required_parameters || []
        next.required_parameters = rpList.map((p) => {
          const key = String(p?.key ?? '')
          if (key && Object.prototype.hasOwnProperty.call(o.required_parameters!, key)) {
            return { ...p, default_value: o.required_parameters![key] }
          }
          return p
        })
      }

      return next as Step
    })
  }

  // Prefer an explicit workflow_name override when present; otherwise default
  // to the variation's title so each variation feels like its own workflow.
  // Fall back to the base template's name only when the variation has no title.
  const name = overrides?.workflow_name || variation.title || templateData.name || 'Untitled Template Workflow'

  const graph_spec = (overrides && overrides.graph_spec !== undefined)
    ? overrides.graph_spec
    : (templateData.graph_spec || {})

  const timeline = (overrides && overrides.timeline !== undefined)
    ? overrides.timeline
    : (templateData.timeline || undefined)

  const saved = await saveWorkflow({
    name,
    request: {
      user_request: name,
      refinement_requests: [],
      // Keep track of the card/template the user clicked on, even if the
      // underlying base template JSON comes from a shared source (e.g. UGC).
      source_template_id: templateId,
      // Also record which curated variation was used so dev tooling can
      // distinguish between different examples built on the same base.
      source_template_variation_id: variation.id,
    },
    steps,
    graph_spec,
    timeline,
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to save workflow from template variation')
  return saved
}

/**
 * Convenience wrapper to create a workflow then navigate to its page.
 * Pass in a navigation function (e.g., router.push) to keep this module framework-agnostic.
 */
export async function createWorkflowAndNavigate(task: string, navigate: (path: string) => void) {
  const saved = await createWorkflowFromTask(task)
  navigate(`/workflows/${saved.id}`)
}

export async function createWorkflowFromManualTool(kind: ManualToolKind): Promise<SavedWorkflow> {
  const { steps, workflowName } = buildStepsForManualTool(kind)

  const saved = await saveWorkflow({
    name: workflowName,
    request: { user_request: workflowName, refinement_requests: [] },
    steps,
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to create workflow from tool')

  // Compile a deterministic graph_spec from steps so the workflow is runnable immediately.
  // This uses /v1/ai/planner/compile-spec (no LLM) and persists the plan into the workflow row.
  try {
    const spec = buildWorkflowSpecFromSteps({ workflowId: saved.id, workflowName, steps })
    const compiled = await compileWorkflowSpec(spec)
    const plan = compiled?.plan
    if (plan && typeof plan === 'object' && Object.keys(plan).length > 0) {
      await updateWorkflow(saved.id, {
        name: workflowName,
        request: { user_request: workflowName, refinement_requests: [] },
        steps,
        graph_spec: plan,
        perform_uploads: false,
      })
    }
  } catch {
    // Best-effort: workflow can still self-compile on first open.
  }

  return saved
}

// Normalize an ordered list of tools into a full ManualStepKind sequence by
// auto-inserting implied steps like 'upload' at the beginning (when a consumer
// is selected with no prior producer) and 'download' at the end.
function normalizeToolSequence(kinds: ManualToolKind[]): ManualStepKind[] {
  const seq: ManualStepKind[] = []
  const needsMedia = (k: ManualToolKind) => (
    k === 'style' ||
    k === 'editor' ||
    k === 'upscale' ||
    k === 'video_style' ||
    k === 'video_lipsync' ||
    k === 'video_character_replace' ||
    k === 'auto_caption' ||
    k === 'analyze_video'
  )
  kinds.forEach((k) => {
    const requiresInput = needsMedia(k)
    const hasProducerBefore = seq.includes('upload') || seq.includes('generate') || seq.includes('video_generate')
    if (requiresInput && !hasProducerBefore) {
      seq.push('upload')
    }
    seq.push(k)
  })
  if (seq.length === 0) return []
  if (seq[seq.length - 1] !== 'download') {
    seq.push('download')
  }
  return seq
}

// Lightweight front-end validation for strict composer mode.
export function isCompatibleToolSequence(kinds: ManualToolKind[]): boolean {
  if (!Array.isArray(kinds)) return false
  type Ctx = 'none' | 'image' | 'video' | 'audio' | 'image_audio' | 'video_audio'
  const chatAgentSupportedTargets: ManualToolKind[] = [
    'generate',
    'style',
    'video_generate',
    'video_style',
    'video_character_replace',
    'video_lipsync',
    'tts',
  ]
  let ctx: Ctx = 'none'
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i]
    if (k === 'chat_agent') {
      let hasSupportedTarget = false
      for (let j = i + 1; j < kinds.length; j++) {
        const next = kinds[j]
        if (next === 'chat_agent') break
        if (chatAgentSupportedTargets.includes(next)) {
          hasSupportedTarget = true
          break
        }
      }
      if (!hasSupportedTarget) return false
      continue
    }
    if (k === 'generate') {
      if (ctx === 'audio') return false
      ctx = ctx === 'image_audio' ? 'image_audio' : 'image'
      continue
    }
    if (k === 'video_generate') {
      if (ctx === 'audio') return false
      ctx = 'video'
      continue
    }
    if (k === 'tts') {
      const nextKind = i < kinds.length - 1 ? kinds[i + 1] : null
      if (i !== kinds.length - 1 && nextKind !== 'video_lipsync') return false
      if (ctx === 'image' || ctx === 'image_audio') {
        ctx = 'image_audio'
      } else if (ctx === 'video' || ctx === 'video_audio') {
        ctx = 'video_audio'
      } else {
        ctx = 'audio'
      }
      continue
    }
    if (k === 'style' || k === 'upscale' || k === 'editor') {
      if (ctx === 'video' || ctx === 'audio' || ctx === 'video_audio') return false
      ctx = ctx === 'image_audio' ? 'image_audio' : 'image'
      continue
    }
    if (k === 'video_style') {
      if (ctx === 'audio') return false
      ctx = 'video'
      continue
    }
    if (k === 'video_lipsync' || k === 'auto_caption' || k === 'video_character_replace') {
      if (k === 'video_lipsync') {
        if (ctx === 'audio') return false
        ctx = 'video'
        continue
      }
      if (ctx === 'image' || ctx === 'audio' || ctx === 'image_audio') return false
      ctx = 'video'
      continue
    }
    if (k === 'analyze_video') {
      // Neutral for media context; allows auto-insert upload when needed at build time
      continue
    }
  }
  return true
}

export async function createWorkflowFromToolsOrdered(kinds: ManualToolKind[], userRequest: string): Promise<SavedWorkflow> {
  const ordered = Array.isArray(kinds) ? kinds : []
  if (ordered.length === 0 && !userRequest.trim()) throw new Error('Please add at least one tool or describe your project')
  if (!isCompatibleToolSequence(ordered)) throw new Error('The selected tools are not compatible in this order')

  const expanded = normalizeToolSequence(ordered)
  if (expanded.length === 0) throw new Error('No tools selected')

  const steps: Step[] = []
  expanded.forEach((stepKind, index) => {
    const id = makeStepId(index, stepKind)
    const nextKind = index < expanded.length - 1 ? expanded[index + 1] : undefined
    steps.push(buildStep(stepKind, id, steps, nextKind))
  })

  const workflowName = userRequest.trim() || ordered.join(' · ')

  const saved = await saveWorkflow({
    name: workflowName,
    request: { user_request: workflowName, refinement_requests: [] },
    steps,
    perform_uploads: false,
  })

  if (!saved?.id) throw new Error('Failed to save workflow')

  try {
    const spec = buildWorkflowSpecFromSteps({ workflowId: saved.id, workflowName, steps })
    const compiled = await compileWorkflowSpec(spec)
    const plan = compiled?.plan
    if (plan && typeof plan === 'object' && Object.keys(plan).length > 0) {
      await updateWorkflow(saved.id, {
        name: workflowName,
        request: { user_request: workflowName, refinement_requests: [] },
        steps,
        graph_spec: plan,
        perform_uploads: false,
      })
    }
  } catch {
    // Best-effort; workflow can still self-compile when opened.
  }

  return saved
}
