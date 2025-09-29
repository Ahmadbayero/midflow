import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { Project } from './types';
import { v4 as uuidv4 } from 'uuid';

interface ProjectState {
  projects: Project[];
  currentProject: Project | null;
  isLoading: boolean;
  error: string | null;
}

interface ProjectActions {
  createProject: (name: string) => Promise<Project>;
  loadProject: (id: string) => Promise<void>;
  updateProject: (project: Partial<Project>) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  setCurrentProject: (project: Project | null) => void;
}

// Define the store with both state and actions
export const useProjectStore = create<ProjectState & ProjectActions>()(
  immer((set, get) => ({
    // Initial state
    projects: [],
    currentProject: null,
    isLoading: false,
    error: null,

    // Actions
    createProject: async (name: string) => {
      set({ isLoading: true, error: null });
      try {
        const newProject: Project = {
          id: uuidv4(),
          name,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          mediaFiles: [],
        };

        // In future, this will create in Supabase
        set(state => {
          state.projects.push(newProject);
          state.currentProject = newProject;
          state.isLoading = false;
        });

        return newProject;
      } catch (error) {
        set({ 
          isLoading: false, 
          error: error instanceof Error ? error.message : 'Unknown error creating project' 
        });
        throw error;
      }
    },

    loadProject: async (id: string) => {
      set({ isLoading: true, error: null });
      try {
        // In future, this will load from Supabase
        const project = get().projects.find(p => p.id === id);
        if (!project) {
          throw new Error(`Project with ID ${id} not found`);
        }

        set(state => {
          state.currentProject = project;
          state.isLoading = false;
        });
      } catch (error) {
        set({ 
          isLoading: false, 
          error: error instanceof Error ? error.message : 'Unknown error loading project' 
        });
        throw error;
      }
    },

    updateProject: async (projectUpdate: Partial<Project>) => {
      set({ isLoading: true, error: null });
      try {
        const currentProject = get().currentProject;
        if (!currentProject) {
          throw new Error('No current project to update');
        }

        // In future, this will update in Supabase
        set(state => {
          const projectIndex = state.projects.findIndex(p => p.id === currentProject.id);
          if (projectIndex !== -1) {
            state.projects[projectIndex] = {
              ...state.projects[projectIndex],
              ...projectUpdate,
              updated_at: new Date().toISOString()
            };
            
            state.currentProject = state.projects[projectIndex];
          }
          state.isLoading = false;
        });
      } catch (error) {
        set({ 
          isLoading: false, 
          error: error instanceof Error ? error.message : 'Unknown error updating project' 
        });
        throw error;
      }
    },

    deleteProject: async (id: string) => {
      set({ isLoading: true, error: null });
      try {
        // In future, this will delete from Supabase
        set(state => {
          state.projects = state.projects.filter(p => p.id !== id);
          if (state.currentProject && state.currentProject.id === id) {
            state.currentProject = null;
          }
          state.isLoading = false;
        });
      } catch (error) {
        set({ 
          isLoading: false, 
          error: error instanceof Error ? error.message : 'Unknown error deleting project' 
        });
        throw error;
      }
    },

    setCurrentProject: (project: Project | null) => {
      set({ currentProject: project });
    }
  }))
);
