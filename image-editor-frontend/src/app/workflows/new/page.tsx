'use client';

import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { compileWorkflowSpec, WorkflowSpecPayload, WorkflowStepSpecPayload, saveWorkflow, SaveWorkflowPayload } from '@/services/workflowService';
import { Step, WorkflowParameter } from '../../../types/workflow';

type BuilderStepType =
  | 'upload'
  | 'analyze_video'
  | 'generate'
  | 'style'
  | 'editor'
  | 'upscale'
  | 'video_generate'
  | 'video_style'
  | 'video_style_seq'
  | 'video_character_replace'
  | 'video_lipsync'
  | 'download';

interface BuilderStep {
  id: string;
  type: BuilderStepType;
}

export default function NewWorkflowBuilderPage() {
  const router = useRouter();
  const [workflowName, setWorkflowName] = useState('Manual Workflow');
  const [styleTitle, setStyleTitle] = useState('Apply Styles (AI)');
  const [styleDescription, setStyleDescription] = useState('Generate styled versions of your uploaded images.');
  const [prompt, setPrompt] = useState('Generate 2 different styles of my images.');
  const [providerId, setProviderId] = useState('replicate');
  const [modelId, setModelId] = useState('bytedance/seedream-4');
  const [compiledPlan, setCompiledPlan] = useState<any | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCompiling, setIsCompiling] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [builderSteps, setBuilderSteps] = useState<BuilderStep[]>([
    { id: 'step_1_upload', type: 'upload' },
    { id: 'step_2_style', type: 'style' },
    { id: 'step_3_download', type: 'download' },
  ]);
  const [newStepType, setNewStepType] = useState<BuilderStepType>('editor');

  const addStep = () => {
    setBuilderSteps(prev => {
      const existingTypes = new Set(prev.map(s => s.type));
      const SINGLETON_TYPES: BuilderStepType[] = [
        'generate',
        'style',
        'video_generate',
        'video_style',
        'video_style_seq',
        'video_character_replace',
        'video_lipsync',
      ];
      if (newStepType === 'analyze_video' && prev.length > 0 && prev[prev.length - 1]?.type === 'analyze_video') {
        setWarning('Add image or video steps after this analysis step before adding another analysis step.');
        return prev;
      }
      if (SINGLETON_TYPES.includes(newStepType) && existingTypes.has(newStepType)) {
        setWarning(`Only one "${newStepType}" step is allowed per workflow.`);
        return prev;
      }

      const index = prev.length + 1;
      const type = newStepType;
      const id = `step_${index}_${type}`;
      return [...prev, { id, type }];
    });
  };

  const changeStepType = (id: string, type: BuilderStepType) => {
    setBuilderSteps(prev => {
      const existingTypes = new Set(prev.filter(s => s.id !== id).map(s => s.type));
      const SINGLETON_TYPES: BuilderStepType[] = [
        'generate',
        'style',
        'video_generate',
        'video_style',
        'video_style_seq',
        'video_character_replace',
        'video_lipsync',
      ];
      const currentIndex = prev.findIndex(s => s.id === id);
      if (type === 'analyze_video' && currentIndex !== -1) {
        const prevType = currentIndex > 0 ? prev[currentIndex - 1]?.type : null;
        const nextType = currentIndex < prev.length - 1 ? prev[currentIndex + 1]?.type : null;
        if (prevType === 'analyze_video' || nextType === 'analyze_video') {
          setWarning('Analysis steps cannot be contiguous. Add image or video steps between them.');
          return prev;
        }
      }
      if (SINGLETON_TYPES.includes(type) && existingTypes.has(type)) {
        setWarning(`Only one "${type}" step is allowed per workflow.`);
        return prev;
      }
      return prev.map(s => (s.id === id ? { ...s, type } : s));
    });
  };

  const removeStep = (id: string) => {
    setBuilderSteps(prev => prev.filter(s => s.id !== id));
  };

  const spec: WorkflowSpecPayload = useMemo(() => {
    const stepsForSpec: WorkflowStepSpecPayload[] = builderSteps.map((s, index): WorkflowStepSpecPayload => {
      const prev = index > 0 ? builderSteps[index - 1] : null;
      const next = index < builderSteps.length - 1 ? builderSteps[index + 1] : null;
      const inputFrom = prev ? [prev.id] : [];

      if (s.type === 'upload') {
        const isReferenceMediaUpload = next?.type === 'analyze_video';
        return {
          id: s.id,
          kind: 'upload',
          title: isReferenceMediaUpload ? 'Upload reference media' : 'Upload images',
          description: isReferenceMediaUpload ? 'Upload reference images or videos to analyze.' : 'Upload one or more images to stylize.',
          input_from: [],
          ui: {
            component_type: 'upload',
            props: {
              max_files: 8,
              allowed_file_types: isReferenceMediaUpload ? ['image', 'video'] : ['image'],
            },
          },
        };
      }

      if (s.type === 'analyze_video') {
        return {
          id: s.id,
          kind: 'analyze_video',
          title: 'Analyze Reference Media (AI)',
          description: 'Analyze reference media into structured prompts for downstream generation.',
          input_from: inputFrom,
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Analyze reference',
            },
          },
        };
      }

      if (s.type === 'generate') {
        // Pure text-to-image generation: no input images required
        // Use placeholders in params so values are resolved from UI inputs at runtime
        return {
          id: s.id,
          kind: 'generate',
          title: 'Generate Images (AI)',
          description: 'Generate images from text prompts.',
          input_from: [],  // No input dependencies
          tool: {
            name: 'image.gen.text_to_image_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate images',
            },
          },
        };
      }

      if (s.type === 'video_generate') {
        // Pure text-to-video generation: no input images required
        return {
          id: s.id,
          kind: 'video_generate',
          title: 'Generate Video (AI)',
          description: 'Generate videos from text prompts.',
          input_from: [],
          tool: {
            name: 'video.gen.text_to_video_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate video',
            },
          },
        };
      }

      if (s.type === 'style') {
        // Use placeholders in params so values are resolved from UI inputs at runtime
        return {
          id: s.id,
          kind: 'style',
          title: styleTitle || 'Apply Styles (AI)',
          description: styleDescription || '',
          input_from: inputFrom,
          tool: {
            name: 'image.gen.text_to_image_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate styles',
            },
          },
        };
      }

      if (s.type === 'video_style_seq') {
        return {
          id: s.id,
          kind: 'video_style',
          title: 'Style Video (Sequential Clips)',
          description: 'Animate or stylize uploaded images into a sequence of short clips.',
          input_from: inputFrom,
          tool: {
            name: 'video.gen.image_to_video_sequential',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
              options: {
                duration_seconds: 5,
                aspect_ratio: '9:16',
              },
              items: [
                {
                  output_uri: `static://processed/\${run.id}/${s.id}/\${iter.media_id}/seg1.mp4`,
                  init_image_uri: '${iter.asset_uri}',
                },
                {
                  output_uri: `static://processed/\${run.id}/${s.id}/\${iter.media_id}/seg2.mp4`,
                  init_from_prev: true,
                },
              ],
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate video (seq clips)',
            },
          },
        };
      }

      if (s.type === 'video_style') {
        return {
          id: s.id,
          kind: 'video_style',
          title: 'Style Video (AI)',
          description: 'Animate or stylize uploaded images into videos.',
          input_from: inputFrom,
          tool: {
            name: 'video.gen.image_to_video_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Generate video',
            },
          },
        };
      }

      if (s.type === 'video_character_replace') {
        return {
          id: s.id,
          kind: 'video_style',
          title: 'Character Replacement (Kling)',
          description: 'Replace the character in a video using a reference image and Kling motion control.',
          input_from: inputFrom,
          tool: {
            name: 'video.gen.video_to_video_kling_motion',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Character replacement',
            },
          },
        };
      }

      if (s.type === 'video_lipsync') {
        return {
          id: s.id,
          kind: 'video_style',
          title: 'Lip Sync Video (AI)',
          description: 'Sync lip movements in an existing video to the provided audio track using AI lip sync models.',
          input_from: inputFrom,
          tool: {
            name: 'video.gen.video_lipsync_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
              prompt: `\${step.${s.id}.prompt}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Lip sync video',
            },
          },
        };
      }

      if (s.type === 'upscale') {
        return {
          id: s.id,
          kind: 'upscale',
          title: 'Upscale Images (AI)',
          description: 'Enhance and upscale images to higher resolution.',
          input_from: inputFrom,
          tool: {
            name: 'image.gen.upscale_batch',
            params: {
              provider_id: `\${step.${s.id}.provider_id}`,
              model_id: `\${step.${s.id}.model_id}`,
            },
          },
          ui: {
            component_type: 'button_action',
            props: {
              button_label: 'Upscale images',
            },
          },
        };
      }

      if (s.type === 'download') {
        return {
          id: s.id,
          kind: 'download',
          title: 'Download results',
          description: 'Download all generated images as a batch.',
          input_from: inputFrom,
          ui: {
            component_type: 'download',
            props: {},
          },
        };
      }

      // Editor is UI-only here; keep it in the spec as a custom_tool with no backend tool.
      return {
        id: s.id,
        kind: 'custom_tool',
        title: 'Editor step',
        description: 'Open the editor to draw selections or masks.',
        input_from: inputFrom,
        ui: {
          component_type: 'button_action',
          props: {
            role: 'editor',
          },
        },
      };
    });

    return {
      id: 'manual_style_workflow',
      name: workflowName || 'Manual Workflow',
      version: 1,
      steps: stepsForSpec,
    };
  }, [workflowName, styleTitle, styleDescription, prompt, providerId, modelId, builderSteps]);

  const handleCompile = async () => {
    setIsCompiling(true);
    setError(null);
    setWarning(null);
    setCompiledPlan(null);
    try {
      const result = await compileWorkflowSpec(spec);
      setCompiledPlan(result.plan || null);
      if (result.warning) setWarning(result.warning);
    } catch (e: any) {
      const msg = typeof e?.message === 'string' ? e.message : 'Failed to compile workflow spec';
      setError(msg);
    } finally {
      setIsCompiling(false);
    }
  };

  const buildStepsForWorkflow = (): Step[] => {
    const steps: Step[] = [];

    const styleParams: WorkflowParameter[] = [
      { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
      { key: 'model_id', label: 'Model ID', default_value: modelId || 'bytedance/seedream-4' },
      { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
    ];

    builderSteps.forEach((s) => {
      if (s.type === 'upload') {
        const stepIndex = builderSteps.findIndex((step) => step.id === s.id);
        const next = stepIndex >= 0 && stepIndex < builderSteps.length - 1 ? builderSteps[stepIndex + 1] : null;
        const isReferenceMediaUpload = next?.type === 'analyze_video';
        const uploadStep: Step = {
          id: s.id,
          title: isReferenceMediaUpload ? 'Upload reference media' : 'Upload images',
          description: isReferenceMediaUpload ? 'Upload reference images or videos to analyze.' : 'Upload one or more images to stylize.',
          component_type: 'upload',
          required_parameters: [],
          allowed_file_types: isReferenceMediaUpload ? ['image', 'video'] : ['image'],
          max_files: 8,
          media: [],
        } as Step;
        steps.push(uploadStep);
        return;
      }

      if (s.type === 'analyze_video') {
        const analyzeVideoStep: Step = {
          id: s.id,
          title: 'Analyze Reference Media (AI)',
          description: 'Analyze reference media into structured prompts for downstream generation.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'brand_description', label: 'Brand & Offer Description', default_value: '' },
            { key: 'target_audience', label: 'Target Audience', default_value: '' },
            { key: 'max_scenes', label: 'Max Scenes', default_value: '20' },
          ],
        } as Step;
        steps.push(analyzeVideoStep);
        return;
      }

      if (s.type === 'generate') {
        // Pure text-to-image generation: no input images
        const generateStep: Step = {
          id: s.id,
          title: 'Generate Images (AI)',
          description: 'Generate images from text prompts.',
          component_type: 'button_action',
          required_parameters: styleParams,
        } as Step;
        steps.push(generateStep);
        return;
      }

      if (s.type === 'video_generate') {
        const videoGenerateStep: Step = {
          id: s.id,
          title: 'Generate Video (AI)',
          description: 'Generate videos from text prompts.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
            { key: 'model_id', label: 'Model ID', default_value: 'google/veo-3.1-fast' },
            { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
          ],
          media_type: 'video',
        } as Step;
        steps.push(videoGenerateStep);
        return;
      }

      if (s.type === 'style') {
        const styleStep: Step = {
          id: s.id,
          title: styleTitle || 'Apply Styles (AI)',
          description: styleDescription || '',
          component_type: 'button_action',
          required_parameters: styleParams,
        } as Step;
        steps.push(styleStep);
        return;
      }

      if (s.type === 'video_style') {
        const videoStyleStep: Step = {
          id: s.id,
          title: 'Style Video (AI)',
          description: 'Animate or stylize uploaded images into videos.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
            { key: 'model_id', label: 'Model ID', default_value: 'wan-video/wan-2.5-i2v-fast' },
            { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
          ],
          media_type: 'video',
        } as Step;
        steps.push(videoStyleStep);
        return;
      }

      if (s.type === 'video_character_replace') {
        const videoCharReplaceStep: Step = {
          id: s.id,
          title: 'Character Replacement (Kling)',
          description: 'Replace the character in a video using a reference image and Kling motion control.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
            { key: 'model_id', label: 'Model ID', default_value: 'kwaivgi/kling-v2.6-motion-control' },
            { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
          ],
          media_type: 'video',
        } as Step;
        steps.push(videoCharReplaceStep);
        return;
      }

      if (s.type === 'video_lipsync') {
        const videoLipsyncStep: Step = {
          id: s.id,
          title: 'Lip Sync Video (AI)',
          description: 'Sync lip movements in an existing video to the provided audio track using AI lip sync models.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
            { key: 'model_id', label: 'Model ID', default_value: 'kwaivgi/kling-lip-sync' },
            { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
          ],
          media_type: 'video',
        } as Step;
        steps.push(videoLipsyncStep);
        return;
      }

      if (s.type === 'video_style_seq') {
        const videoStyleSeqStep: Step = {
          id: s.id,
          title: 'Style Video (Sequential Clips)',
          description: 'Animate or stylize uploaded images into a sequence of short clips.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider ID', default_value: providerId || 'replicate' },
            { key: 'model_id', label: 'Model ID', default_value: 'wan-video/wan-2.5-i2v-fast' },
            { key: 'prompt', label: 'Prompt', default_value: prompt || '' },
          ],
          media_type: 'video',
        } as Step;
        steps.push(videoStyleSeqStep);
        return;
      }

      if (s.type === 'editor') {
        // Editor-only step: opens the image editor, does not invoke PlanV2 directly.
        const previousUpload = [...steps].reverse().find(st => st.component_type === 'upload');
        const editorStep: Step = {
          id: s.id,
          title: 'Make Selection (Editor)',
          description: 'Open the editor and draw selections or masks.',
          component_type: 'button_action',
          required_parameters: [],
          requires_editor_input: true,
          editor_mode: 'foreground_selection',
          editor_prompt: 'Draw a selection around the subject or object to keep or remove.',
          media_source_step_id: previousUpload ? previousUpload.id : undefined,
        } as Step;
        steps.push(editorStep);
        return;
      }

      if (s.type === 'upscale') {
        const upscaleStep: Step = {
          id: s.id,
          title: 'Upscale Images (AI)',
          description: 'Enhance and upscale images to higher resolution.',
          component_type: 'button_action',
          required_parameters: [
            { key: 'provider_id', label: 'Provider', default_value: providerId },
            { key: 'model_id', label: 'Model', default_value: 'philz1337x/clarity-upscaler' },
          ],
        } as Step;
        steps.push(upscaleStep);
        return;
      }

      if (s.type === 'download') {
        const downloadStep: Step = {
          id: s.id,
          title: 'Download results',
          description: 'Download all generated images as a batch.',
          component_type: 'download',
          required_parameters: [],
        } as Step;
        steps.push(downloadStep);
        return;
      }
    });

    return steps;
  };

  const handleSaveAndOpen = async () => {
    setIsSaving(true);
    setSaveError(null);
    setError(null);
    try {
      let plan = compiledPlan;
      if (!plan) {
        const result = await compileWorkflowSpec(spec);
        plan = result.plan || null;
        setCompiledPlan(plan);
        if (result.warning) setWarning(result.warning);
      }
      if (!plan) {
        throw new Error('Compiled plan is missing.');
      }

      const stepsForWorkflow = buildStepsForWorkflow();
      const payload: SaveWorkflowPayload = {
        name: workflowName || 'Manual Style Workflow',
        request: {
          user_request: prompt || 'Manual style workflow',
          refinement_requests: [],
        },
        steps: stepsForWorkflow,
        graph_spec: plan,
        perform_uploads: true,
      };

      const saved = await saveWorkflow(payload);
      if (!saved || !saved.id) {
        throw new Error('Save workflow response was missing an id.');
      }
      router.push(`/workflows/${encodeURIComponent(saved.id)}`);
    } catch (e: any) {
      const msg = typeof e?.message === 'string' ? e.message : 'Failed to save and open workflow';
      setSaveError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 space-y-6" style={{ background: 'var(--editor-bg-primary)', color: 'var(--editor-text-primary)', minHeight: '100vh' }}>
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold" style={{ color: 'var(--editor-text-primary)' }}>Workflow Builder (Manual Spec)</h1>
        <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>
          Build your workflow step-by-step, then compile it to a PlanV2 graph
          and open it in the runner.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <div className="rounded-lg p-4 space-y-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
            <h2 className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Workflow</h2>
            <label className="block text-sm space-y-1">
              <span style={{ color: 'var(--editor-text-secondary)' }}>Workflow name</span>
              <input
                type="text"
                value={workflowName}
                onChange={(e) => setWorkflowName(e.target.value)}
                className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
              />
            </label>
          </div>

          <div className="rounded-lg p-4 space-y-3" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
            <div className="flex items-center justify-between">
              <h2 className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Steps</h2>
              <div className="flex items-center gap-2 text-xs">
                <select
                  className="rounded px-2 py-1 text-xs focus:outline-none focus:ring-1"
                  style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
                  value={newStepType}
                  onChange={(e) => setNewStepType(e.target.value as BuilderStep['type'])}
                >
                  <option value="upload">Upload</option>
                  <option value="analyze_video">Analyze Reference Media (AI)</option>
                  <option value="generate">Generate (AI)</option>
                  <option value="style">Style (AI)</option>
                  <option value="editor">Editor</option>
                  <option value="upscale">Upscale (AI)</option>
                  <option value="video_generate">Generate Video (AI)</option>
                  <option value="video_style">Style Video (AI)</option>
                  <option value="video_style_seq">Style Video (Seq Clips)</option>
                  <option value="video_character_replace">Character Replacement (Kling)</option>
                  <option value="video_lipsync">Lip Sync Video (AI)</option>
                  <option value="download">Download</option>
                </select>
                <button
                  type="button"
                  onClick={addStep}
                  className="inline-flex items-center rounded px-2 py-1 text-xs font-medium text-white"
                  style={{ background: 'var(--editor-accent)' }}
                >
                  + Add step
                </button>
              </div>
            </div>

            <ol className="space-y-2 text-sm">
              {builderSteps.map((s, index) => (
                <li
                  key={s.id}
                  className="flex items-center justify-between rounded px-2 py-1.5"
                  style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)' }}
                >
                  <div className="flex flex-col">
                    <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Step {index + 1}</span>
                    <span className="text-sm" style={{ color: 'var(--editor-text-primary)' }}>
                      {s.type === 'upload' && 'Upload images'}
                      {s.type === 'analyze_video' && 'Analyze Reference Media (AI)'}
                      {s.type === 'generate' && 'Generate Images (AI)'}
                      {s.type === 'style' && 'Apply Styles (AI)'}
                      {s.type === 'editor' && 'Make Selection (Editor)'}
                      {s.type === 'upscale' && 'Upscale Images (AI)'}
                      {s.type === 'download' && 'Download results'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      className="rounded px-2 py-1 text-xs focus:outline-none focus:ring-1"
                      style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
                      value={s.type}
                      onChange={(e) => changeStepType(s.id, e.target.value as BuilderStep['type'])}
                    >
                      <option value="upload">Upload</option>
                      <option value="analyze_video">Analyze Reference Media (AI)</option>
                      <option value="generate">Generate (AI)</option>
                      <option value="style">Style (AI)</option>
                      <option value="editor">Editor</option>
                      <option value="upscale">Upscale (AI)</option>
                      <option value="video_generate">Generate Video (AI)</option>
                      <option value="video_style">Style Video (AI)</option>
                      <option value="video_style_seq">Style Video (Seq Clips)</option>
                      <option value="video_character_replace">Character Replacement (Kling)</option>
                      <option value="video_lipsync">Lip Sync Video (AI)</option>
                      <option value="download">Download</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => removeStep(s.id)}
                      disabled={builderSteps.length <= 1}
                      className="text-xs disabled:opacity-40"
                      style={{ color: 'var(--editor-error)' }}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="space-y-3 rounded-lg p-4" style={{ background: 'var(--editor-bg-tertiary)', border: '1px solid var(--editor-border)' }}>
          <h2 className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Style step configuration</h2>
          <p className="text-xs mb-1" style={{ color: 'var(--editor-text-muted)' }}>
            These settings apply to the first Style (AI) step in your list.
          </p>
          <label className="block text-sm space-y-1">
            <span style={{ color: 'var(--editor-text-secondary)' }}>Title</span>
            <input
              type="text"
              value={styleTitle}
              onChange={(e) => setStyleTitle(e.target.value)}
              className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
              style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
            />
          </label>
          <label className="block text-sm space-y-1">
            <span style={{ color: 'var(--editor-text-secondary)' }}>Description</span>
            <textarea
              value={styleDescription}
              onChange={e => setStyleDescription(e.target.value)}
              rows={2}
              className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
              style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
            />
          </label>
          <label className="block text-sm space-y-1">
            <span style={{ color: 'var(--editor-text-secondary)' }}>Prompt</span>
            <textarea
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              rows={3}
              className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
              style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm space-y-1">
              <span style={{ color: 'var(--editor-text-secondary)' }}>Provider ID</span>
              <input
                type="text"
                value={providerId}
                onChange={e => setProviderId(e.target.value)}
                className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
              />
            </label>
            <label className="block text-sm space-y-1">
              <span style={{ color: 'var(--editor-text-secondary)' }}>Model ID</span>
              <input
                type="text"
                value={modelId}
                onChange={e => setModelId(e.target.value)}
                className="w-full rounded px-2 py-1 text-sm focus:outline-none focus:ring-1"
                style={{ background: 'var(--editor-bg-secondary)', border: '1px solid var(--editor-border)', color: 'var(--editor-text-primary)' }}
              />
            </label>
          </div>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={handleCompile}
          disabled={isCompiling}
          className="inline-flex items-center rounded px-4 py-1.5 text-sm font-medium text-white disabled:opacity-60"
          style={{ background: 'var(--editor-accent)' }}
        >
          {isCompiling ? 'Compiling…' : 'Compile PlanV2'}
        </button>
        <button
          type="button"
          onClick={handleSaveAndOpen}
          disabled={isCompiling || isSaving}
          className="inline-flex items-center rounded px-4 py-1.5 text-sm font-medium text-white disabled:opacity-60"
          style={{ background: 'var(--editor-success)' }}
        >
          {isSaving ? 'Saving…' : 'Save & Open in Runner'}
        </button>
        {error && <span className="text-sm" style={{ color: 'var(--editor-error)' }}>{error}</span>}
        {!error && warning && <span className="text-sm" style={{ color: 'var(--editor-warning)' }}>{warning}</span>}
        {saveError && <span className="text-sm" style={{ color: 'var(--editor-error)' }}>{saveError}</span>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>WorkflowSpec (request)</h2>
            <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Sent to /v1/ai/planner/compile-spec</span>
          </div>
          <pre className="max-h-96 overflow-auto rounded p-3 text-xs" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-text-secondary)' }}>
            {JSON.stringify(spec, null, 2)}
          </pre>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Compiled PlanV2</h2>
            <span className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>Response from backend</span>
          </div>
          <pre className="max-h-96 overflow-auto rounded p-3 text-xs" style={{ background: 'var(--editor-bg-tertiary)', color: 'var(--editor-success)' }}>
            {compiledPlan ? JSON.stringify(compiledPlan, null, 2) : '// Compile a spec to see the graph here'}
          </pre>
        </div>
      </div>
    </div>
  );
}
