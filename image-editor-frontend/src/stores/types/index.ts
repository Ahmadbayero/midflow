import { MediaFile, ProcessingResult, SelectionArea } from '@/types/media';

// User types for future Supabase implementation
export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url?: string;
}

export interface Project {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  mediaFiles: MediaFile[];
  user_id?: string; // For future Supabase integration
}

export interface Message {
  id: string;
  text: string;
  type: 'user' | 'system' | 'assistant' | 'processing' | 'error';
  timestamp: Date;
  result?: ProcessingResult;
}

export interface EditorHistory {
  id: string;
  mediaFileId: string;
  operations: {
    id: string;
    instruction: string;
    selections?: SelectionArea[];
    resultPath: string;
    timestamp: Date;
  }[];
}
