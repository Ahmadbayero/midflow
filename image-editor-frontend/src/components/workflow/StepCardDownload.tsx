import React from 'react';
import { UploadedMediaFile } from '../../types/media';

type StepCardDownloadProps = {
  mediaFilesForStep?: UploadedMediaFile[];
  resolveMediaUrl: (p?: string) => string;
  preferredMediaSrc: (m: any) => string;
  handleMediaLoadError: (e: React.SyntheticEvent<HTMLImageElement | HTMLVideoElement | HTMLAudioElement>) => void;
};

export function StepCardDownload({ mediaFilesForStep, resolveMediaUrl, preferredMediaSrc, handleMediaLoadError }: StepCardDownloadProps): React.ReactElement {
  return (
    <div className="mt-3">
      {mediaFilesForStep && mediaFilesForStep.length > 0 ? (
        <div className="flex flex-wrap gap-3">
          {mediaFilesForStep.map((mediaFile) => {
            const isVideoDownloadItem = String(mediaFile.type || '').toLowerCase().startsWith('video');
            const src = resolveMediaUrl(preferredMediaSrc(mediaFile as any));
            return (
              <button
                key={mediaFile.id}
                onClick={async () => {
                  try {
                    const response = await fetch(mediaFile.url);
                    const blob = await response.blob();
                    const blobUrl = URL.createObjectURL(blob);
                    const link = document.createElement('a');
                    link.href = blobUrl;

                    const defaultExt = isVideoDownloadItem ? '.mp4' : '.png';
                    const urlParts = mediaFile.url.split('/');
                    let urlFilename = urlParts[urlParts.length - 1] || '';
                    urlFilename = urlFilename.split('?')[0].split('#')[0];

                    let ext = '';
                    const lastDotInUrl = urlFilename.lastIndexOf('.');
                    if (lastDotInUrl > 0 && lastDotInUrl < urlFilename.length - 1) {
                      ext = urlFilename.slice(lastDotInUrl);
                    }
                    if (!ext) {
                      ext = defaultExt;
                    }

                    let baseName = mediaFile.name || urlFilename || `output_${mediaFile.id}`;
                    baseName = baseName.split('?')[0].split('#')[0];
                    const lastDotInBase = baseName.lastIndexOf('.');
                    if (lastDotInBase > 0) {
                      baseName = baseName.slice(0, lastDotInBase);
                    }
                    if (!baseName) {
                      baseName = `output_${mediaFile.id}`;
                    }

                    const filename = `${baseName}${ext}`;
                    link.download = filename;
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                    URL.revokeObjectURL(blobUrl);
                  } catch (err) {
                    console.error('Download failed:', err);
                    window.open(mediaFile.url, '_blank');
                  }
                }}
                className="relative aspect-square w-24 h-24 rounded-md transition-all cursor-pointer group"
                title={`Download ${mediaFile.name || (isVideoDownloadItem ? 'video' : 'image')}`}
              >
                {isVideoDownloadItem ? (
                  <video src={src} className="w-full h-full object-cover rounded-md" playsInline muted onError={handleMediaLoadError} />
                ) : (
                  <img src={src} alt={mediaFile.name || `Output file ${mediaFile.id}`} className="w-full h-full object-cover rounded-md" onError={handleMediaLoadError} />
                )}
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all rounded-md flex items-center justify-center">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-white opacity-0 group-hover:opacity-100 transition-opacity" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 010 6h10a3 3 0 010 6v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="text-sm" style={{ color: 'var(--editor-text-muted)' }}>No output files generated yet. Run the workflow to generate images.</p>
      )}
    </div>
  );
}
