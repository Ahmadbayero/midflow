import React from 'react';
import { Step } from '../../types/workflow';
import { UploadedMediaFile } from '../../types/media';

const AUDIO_VISUAL_BARS = [0.45, 0.72, 0.56, 0.82, 0.38];

type StepCardUploadProps = {
  step: Step;
  mediaFilesForStep?: UploadedMediaFile[];
  activeMediaFileForStep?: UploadedMediaFile | null;
  isStepDisabled: boolean;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleDragOver: (e: React.DragEvent<HTMLLabelElement>) => void;
  handleDragLeave: (e: React.DragEvent<HTMLLabelElement>) => void;
  handleDrop: (e: React.DragEvent<HTMLLabelElement>) => void;
  resolveMediaUrl: (p?: string) => string;
  preferredMediaSrc: (m: any) => string;
  onSetActiveMediaForStep?: (id: string) => void;
  onFileDelete?: (id: string) => void;
  handleMediaLoadError: (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>) => void;
};

export function StepCardUpload({
  step,
  mediaFilesForStep,
  activeMediaFileForStep,
  isStepDisabled,
  handleFileUpload,
  handleDragOver,
  handleDragLeave,
  handleDrop,
  resolveMediaUrl,
  preferredMediaSrc,
  onSetActiveMediaForStep,
  onFileDelete,
  handleMediaLoadError,
}: StepCardUploadProps): React.ReactElement {
  return (
    <div className="mt-4">
      <input
        id={`file-upload-input-${step.id}`}
        type="file"
        className="hidden"
        onChange={handleFileUpload}
        multiple={!step.max_files || step.max_files > 1}
        disabled={isStepDisabled}
        accept={step.allowed_file_types ? step.allowed_file_types.map(type => `${type}/*`).join(',') : '*'}
      />

      <p className="text-xs mb-3" style={{ color: 'var(--editor-text-muted)' }}>
        {step.allowed_file_types ? `Allowed types: ${step.allowed_file_types.join(', ')}. ` : ''}
        {step.max_files ? `Max files: ${step.max_files}.` : ''}
      </p>

      {(!mediaFilesForStep || mediaFilesForStep.length === 0) ? (
        <label
          htmlFor={`file-upload-input-${step.id}`}
          className={`flex flex-col items-center justify-center w-full h-36 rounded-xl transition-all duration-200 ${isStepDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:opacity-80'}`}
          style={{ background: 'var(--editor-bg-tertiary)' }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className="flex flex-col items-center justify-center py-6">
            <div className="w-12 h-12 mb-3 rounded-full flex items-center justify-center" style={{ background: 'var(--editor-bg-secondary)' }}>
              <svg className="w-6 h-6" style={{ color: isStepDisabled ? 'var(--editor-text-muted)' : 'var(--editor-accent)' }} aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 20 16">
                <path stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 13h3a3 3 0 010 6h-.025A5.56 5.56 0 00 16 6.5 5.5 5.5 0 00 5.207 5.021C5.137 5.017 5.071 5 5 5a4 4 0 0 0 0 8h2.167M10 15V6m0 0L8 8m2-2 2 2"/>
              </svg>
            </div>
            <p className="mb-1 text-sm" style={{ color: 'var(--editor-text-secondary)' }}>
              <span className="font-medium" style={{ color: 'var(--editor-text-primary)' }}>Click to upload</span> or drag and drop
            </p>
            <p className="text-xs" style={{ color: 'var(--editor-text-muted)' }}>
              Images, video, or audio
            </p>
          </div>
        </label>
      ) : (
        <div>
          <h4 className="section-header">Uploaded Media</h4>
          {mediaFilesForStep.length > 0 && (
            <div className="flex flex-wrap gap-3 mb-4">
              {mediaFilesForStep.map((mediaFile) => {
                const tRaw = mediaFile.type || '';
                const t = String(tRaw || '').toLowerCase();
                const pathLower = String(mediaFile.serverFilePath || mediaFile.url || mediaFile.name || '').toLowerCase();
                const looksVideoByExt = pathLower.endsWith('.mp4') || pathLower.endsWith('.webm') || pathLower.endsWith('.mov');
                const looksAudioByExt = pathLower.endsWith('.mp3') || pathLower.endsWith('.wav') || pathLower.endsWith('.m4a') || pathLower.endsWith('.ogg');
                const isVideoItem = t.startsWith('video') || looksVideoByExt;
                const isAudioItem = t.startsWith('audio') || looksAudioByExt;
                const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));

                return (
                  <div
                    key={mediaFile.id}
                    className={`media-thumb w-24 h-24 group ${activeMediaFileForStep?.id === mediaFile.id ? 'media-thumb-selected' : ''}`}
                    onClick={() => !isStepDisabled && onSetActiveMediaForStep && onSetActiveMediaForStep(mediaFile.id)}
                  >
                    {onFileDelete && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onFileDelete(mediaFile.id);
                        }}
                        className="absolute -top-2 -right-2 z-10 p-1 rounded-full opacity-0 group-hover:opacity-100 transition-all duration-200"
                        style={{ background: 'var(--editor-text-muted)', color: 'var(--editor-bg-primary)' }}
                        aria-label="Delete file"
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                    {isVideoItem ? (
                      <video src={src} className="w-full h-full object-cover" playsInline muted loop onError={handleMediaLoadError} />
                    ) : isAudioItem ? (
                      <div className="w-full h-full p-1.5">
                        <div className="editor-audio-card editor-audio-card--compact">
                          <div className="editor-audio-card__glow" />
                          <div className="editor-audio-card__icon">
                            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M14 3.23v17.54a3.5 3.5 0 1 1-2-3.15V6.5l8-2v9.77a3.5 3.5 0 1 1-2-3.15V5.06l-4 1v11.56a3.5 3.5 0 1 1-2-3.15V3.73l2-.5Z" />
                            </svg>
                          </div>
                          <div className="editor-audio-card__visual" aria-hidden="true">
                            {AUDIO_VISUAL_BARS.map((height, index) => (
                              <span
                                key={index}
                                className="editor-audio-card__bar"
                                style={{ height: `${Math.round(height * 100)}%` }}
                              />
                            ))}
                          </div>
                          <div className="editor-audio-card__compact-label">Audio</div>
                        </div>
                      </div>
                    ) : (
                      <img src={src} alt={mediaFile.name || `Uploaded file ${mediaFile.id}`} title={mediaFile.name} className="w-full h-full object-cover" onError={handleMediaLoadError} />
                    )}
                    {activeMediaFileForStep?.id === mediaFile.id && (
                      <div className="absolute inset-0 flex items-center justify-center rounded-lg" style={{ background: 'var(--editor-accent-subtle)' }}>
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-7 w-7" style={{ color: 'var(--editor-text-primary)' }} viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                        </svg>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="flex justify-start">
            {(!step.max_files || (mediaFilesForStep && mediaFilesForStep.length < step.max_files)) && (
              <label htmlFor={`file-upload-input-${step.id}`} className={`editor-btn-secondary text-xs ${isStepDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                {step.max_files === 1 ? 'Change Upload' : 'Add More Files'}
              </label>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
