import { SelectionArea } from '@/types/media';
import { apiService, VideoSegmentPayload, VideoSegmentResponse } from './apiService';

// Define a more specific type for cutout selections if needed, based on backend expectations
interface CutoutPayload {
  image_path: string;
  selections: SelectionArea[];
}

// Payload for the new mask-based cutout endpoint
interface MaskCutoutPayload {
  image_path: string;
  mask_paths: string[]; // Changed from mask_path to mask_paths
}

interface CutoutResponse {
  message: string;
  output_path: string;
}

export const toolService = {
  /**
   * Applies the cutout tool to an image using the backend service.
   * @param imagePath The server-accessible path to the image.
   * @param selections An array of selection objects for the cutout.
   * @returns The backend's response, typically including the path to the cutout image.
   */
  applyCutout: async (
    imagePath: string,
    selections: SelectionArea[]
  ): Promise<CutoutResponse> => {
    console.log('Tool Service: Applying cutout to', imagePath, 'with selections:', selections);

    const payload: CutoutPayload = {
      image_path: imagePath,
      selections: selections,
    };

        const response = await fetch('/api/editing/cutout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errorDetail = `Request failed with status ${response.status}`;
      try {
        const errorData = await response.json();
        errorDetail = errorData.detail || errorDetail;
      } catch (e) {
        // If response is not JSON, use the status text or a generic message
        errorDetail = response.statusText || errorDetail;
      }
      console.error('Cutout tool API error:', errorDetail);
      throw new Error(errorDetail);
    }

    return response.json() as Promise<CutoutResponse>;
  },

    /**
   * Applies a cutout to an image using a binary mask.
   * @param imagePath The server-accessible path to the image.
   * @param maskPath The server-accessible path to the binary mask.
   * @returns The backend's response, including the path to the cutout image.
   */
  applyCutoutWithMask: async (
    imagePath: string,
    maskPaths: string[] // Changed from maskPath to maskPaths
  ): Promise<CutoutResponse> => {
    console.log('Tool Service: Applying cutout with masks to', imagePath, 'using masks:', maskPaths);

    const payload: MaskCutoutPayload = {
      image_path: imagePath,
      mask_paths: maskPaths, // Changed from mask_path to mask_paths
    };

    const response = await fetch('/api/editing/cutout-by-mask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      let errorDetail = `Request failed with status ${response.status}`;
      try {
        const errorData = await response.json();
        errorDetail = errorData.detail || errorDetail;
      } catch (e) {
        errorDetail = response.statusText || errorDetail;
      }
      console.error('Mask cutout API error:', errorDetail);
      throw new Error(errorDetail);
    }

    return response.json() as Promise<CutoutResponse>;
  },

    segmentVideoObject: async (
    payload: VideoSegmentPayload
  ): Promise<VideoSegmentResponse> => {
    console.log('Tool Service: Delegating video segmentation to API service.');
    return apiService.segmentVideoObject(payload);
  },

  // Future tool-related API calls can be added here
};
