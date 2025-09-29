import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { persist } from 'zustand/middleware';

interface UiState {
  theme: 'light' | 'dark' | 'system';
  sidebarWidth: number;
  chatPanelWidth: number;
  isMobileMenuOpen: boolean;
  showConfirmationDialogs: boolean;
}

interface UiActions {
  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  setSidebarWidth: (width: number) => void;
  setChatPanelWidth: (width: number) => void;
  toggleMobileMenu: () => void;
  setShowConfirmationDialogs: (show: boolean) => void;
  resetLayout: () => void;
}

// Define default UI values
const DEFAULT_SIDEBAR_WIDTH = 80;
const DEFAULT_CHAT_PANEL_WIDTH = 350;

export const useUiStore = create<UiState & UiActions>()(
  persist(
    immer((set) => ({
      // Initial state
      theme: 'system',
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      chatPanelWidth: DEFAULT_CHAT_PANEL_WIDTH,
      isMobileMenuOpen: false,
      showConfirmationDialogs: true,

      // Actions
      setTheme: (theme) => {
        set(state => {
          state.theme = theme;
        });
      },

      setSidebarWidth: (width) => {
        set(state => {
          state.sidebarWidth = Math.max(50, width); // Enforce minimum width
        });
      },

      setChatPanelWidth: (width) => {
        set(state => {
          state.chatPanelWidth = Math.max(250, width); // Enforce minimum width
        });
      },

      toggleMobileMenu: () => {
        set(state => {
          state.isMobileMenuOpen = !state.isMobileMenuOpen;
        });
      },

      setShowConfirmationDialogs: (show) => {
        set(state => {
          state.showConfirmationDialogs = show;
        });
      },

      resetLayout: () => {
        set(state => {
          state.sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
          state.chatPanelWidth = DEFAULT_CHAT_PANEL_WIDTH;
        });
      }
    })),
    {
      name: 'ai-media-editor-ui-settings',
      // Only persist these fields in local storage
      partialize: (state) => ({
        theme: state.theme,
        showConfirmationDialogs: state.showConfirmationDialogs
      })
    }
  )
);
