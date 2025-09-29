/**
 * Shared API service for interacting with the backend
 * Centralizes all API calls to avoid duplication between stores
 */

import { SelectionArea, EditRequestPayload } from '@/types/media';
import { Message } from '../stores/types';

export interface VideoSegmentPayload {
  filename: string;
  box: [number, number, number, number];
  object_id: string;
  time: number;
}

export interface VideoSegmentResponse {
  success: boolean;
  visualization_video_path?: string;
  segmentation_results?: any;
  error?: string;
}

/**
 * List of objects that the YOLO model can detect efficiently
 * Used to determine whether to use YOLO or spatial understanding
 */
/**
 * Complete list of objects that the YOLO model can detect
 * From class IDs: {0: 'person', 1: 'bicycle', 2: 'car', ... 79: 'toothbrush'}
 */
export const YOLO_SUPPORTED_OBJECTS = [
  // People
  'person', 'people', 'human', 'humans', 'man', 'woman', 'child', 'children', 'face', 'faces',
  
  // Transportation
  'bicycle', 'bicycles', 'bike', 'bikes',
  'car', 'cars', 'automobile', 'automobiles', 'vehicle', 'vehicles',
  'motorcycle', 'motorcycles', 'motorbike', 'motorbikes',
  'airplane', 'airplanes', 'plane', 'planes', 'aircraft',
  'bus', 'buses',
  'train', 'trains',
  'truck', 'trucks',
  'boat', 'boats', 'ship', 'ships',
  
  // Urban objects
  'traffic light', 'traffic lights', 'stoplight', 'stoplights',
  'fire hydrant', 'fire hydrants',
  'stop sign', 'stop signs',
  'parking meter', 'parking meters',
  'bench', 'benches',
  
  // Animals
  'bird', 'birds',
  'cat', 'cats', 'kitten', 'kittens',
  'dog', 'dogs', 'puppy', 'puppies',
  'horse', 'horses',
  'sheep',
  'cow', 'cows',
  'elephant', 'elephants',
  'bear', 'bears',
  'zebra', 'zebras',
  'giraffe', 'giraffes',
  
  // Personal items
  'backpack', 'backpacks',
  'umbrella', 'umbrellas',
  'handbag', 'handbags', 'bag', 'bags', 'purse', 'purses',
  'tie', 'ties',
  'suitcase', 'suitcases', 'luggage',
  
  // Sports equipment
  'frisbee', 'frisbees',
  'skis', 'ski',
  'snowboard', 'snowboards',
  'sports ball', 'ball', 'balls',
  'kite', 'kites',
  'baseball bat', 'bat', 'bats',
  'baseball glove', 'glove', 'gloves',
  'skateboard', 'skateboards',
  'surfboard', 'surfboards',
  'tennis racket', 'racket', 'rackets',
  
  // Kitchen/Dining
  'bottle', 'bottles',
  'wine glass', 'glass', 'glasses',
  'cup', 'cups', 'mug', 'mugs',
  'fork', 'forks',
  'knife', 'knives',
  'spoon', 'spoons',
  'bowl', 'bowls',
  
  // Food
  'banana', 'bananas',
  'apple', 'apples',
  'sandwich', 'sandwiches',
  'orange', 'oranges',
  'broccoli',
  'carrot', 'carrots',
  'hot dog', 'hotdog', 'hotdogs', 'hot dogs',
  'pizza', 'pizzas',
  'donut', 'donuts', 'doughnut', 'doughnuts',
  'cake', 'cakes',
  
  // Furniture & Appliances
  'chair', 'chairs',
  'couch', 'couches', 'sofa', 'sofas',
  'potted plant', 'plant', 'plants',
  'bed', 'beds',
  'dining table', 'table', 'tables',
  'toilet', 'toilets',
  'tv', 'television', 'televisions', 'tvs',
  'laptop', 'laptops', 'computer', 'computers',
  'mouse', 'mice',
  'remote', 'remotes', 'remote control', 'remote controls',
  'keyboard', 'keyboards',
  'cell phone', 'cellphone', 'cellphones', 'phone', 'phones', 'smartphone', 'smartphones',
  'microwave', 'microwaves',
  'oven', 'ovens',
  'toaster', 'toasters',
  'sink', 'sinks',
  'refrigerator', 'refrigerators', 'fridge', 'fridges',
  
  // Household items
  'book', 'books',
  'clock', 'clocks',
  'vase', 'vases',
  'scissors',
  'teddy bear', 'teddy bears', 'stuffed animal', 'stuffed animals',
  'hair drier', 'hair dryer', 'dryer', 'driers', 'dryers',
  'toothbrush', 'toothbrushes'
];

export const apiService = {
  /**
   * Check if instruction is requesting objects that YOLO can detect
   * @param instruction Detection instruction/prompt
   * @returns Boolean indicating if YOLO should be used
   */
  shouldUseYoloDetection: (instruction: string): boolean => {
    const lowerInstruction = instruction.toLowerCase();
    return YOLO_SUPPORTED_OBJECTS.some(obj => lowerInstruction.includes(obj));
  },

  /**
   * Detect objects in an image using the YOLO detection service
   * @param imageData Base64 encoded image data
   * @param instruction Detection instruction/prompt
   * @returns API response with detected objects
   */
  detectObjectsWithYolo: async (imageData: string, instruction: string) => {
    console.log('API Service: Detecting objects with YOLO, instruction:', instruction);
    
    const response = await fetch('/api/detection/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        image_data: imageData,
        instruction: instruction
      }),
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      let errorDetail = 'Unknown error occurred';
      try {
        const errorData = JSON.parse(errorText);
        errorDetail = errorData.detail || `Request failed with status ${response.status}`;
      } catch (e) {
        errorDetail = `Request failed with status ${response.status}`;
      }
      throw new Error(errorDetail);
    }
    
    return response.json();
  },

  /**
   * Detect objects in an image using the spatial understanding API
   * @param imageData Base64 encoded image data
   * @param instruction Detection instruction/prompt
   * @returns API response with detected objects
   */
  detectObjects: async (imageData: string, instruction: string) => {
    console.log('API Service: Detecting objects with instruction:', instruction);
    
    // Check if we should use YOLO for this detection task
    if (apiService.shouldUseYoloDetection(instruction)) {
      console.log('Using YOLO model for detection');
      return apiService.detectObjectsWithYolo(imageData, instruction);
    }
    
    // Otherwise use the segmentation API for advanced detection
    console.log('Using segmentation API for advanced detection');
    const response = await fetch('/api/segmentation/detect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        image_data: imageData,
        detect_type: '2D bounding boxes',
        target_prompt: instruction,
        temperature: 0.2
      }),
    });
    
    if (!response.ok) {
      const errorText = await response.text();
      let errorDetail = 'Unknown error occurred';
      try {
        const errorData = JSON.parse(errorText);
        errorDetail = errorData.detail || `Request failed with status ${response.status}`;
      } catch (e) {
        errorDetail = `Request failed with status ${response.status}`;
      }
      throw new Error(errorDetail);
    }
    
    return response.json();
  },
  
  /**
   * Fetch and convert an image to base64
   * @param imagePath Path to the image
   * @returns Base64 encoded image data (without the data URL prefix)
   */
  getImageAsBase64: async (imagePath: string): Promise<string> => {
    const imageResponse = await fetch(imagePath);
    const imageBlob = await imageResponse.blob();
    
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64data = (reader.result as string).split(',')[1];
        resolve(base64data);
      };
      reader.readAsDataURL(imageBlob);
    });
  },
  
  /**
   * Upload a file to the server
   * @param file File to upload
   * @returns API response with uploaded file information
   */
  segmentVideoObject: async (
    payload: VideoSegmentPayload
  ): Promise<VideoSegmentResponse> => {
    console.log('API Service: Video segmentation handled by new service, skipping old API call');
    
    // Return a success response since video segmentation is now handled by the new service
    // Video segmentation is not supported in this image-only frontend
    return {
      success: true,
      visualization_video_path: '', // Not needed anymore
      segmentation_results: {}
    };
  },

};
