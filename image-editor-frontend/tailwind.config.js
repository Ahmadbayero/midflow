/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        // Primary brand color with variations
        primary: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#60a5fa',
          500: '#3b82f6',  // Main primary color
          600: '#2563eb',
          700: '#1d4ed8',
          800: '#1e40af',
          900: '#1e3a8a',
          950: '#172554',
        },
        // Accent color
        accent: {
          50: '#EFF5FF',
          100: '#DBE8FE',
          200: '#BDD3FD',
          300: '#8FB7FA',
          400: '#6BA3F7',
          500: '#4B8BF5',  // Main accent color
          600: '#3B7BE5',
          700: '#2D6BD4',
          800: '#255BBF',
          900: '#1F4DA6',
          950: '#132E66',
        },
        // Custom background colors for dark and light mode
        background: {
          light: '#ffffff',
          dark: '#08080a',
        },
        // Surface colors (cards, modals, etc.)
        surface: {
          light: '#f9fafb',
          dark: '#131316',
        },
        // Custom border colors
        border: {
          light: '#e5e7eb',
          dark: 'rgba(255, 255, 255, 0.06)',
        },
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
      },
      boxShadow: {
        'soft-light': '0 4px 20px rgba(0, 0, 0, 0.05)',
        'soft-dark': '0 4px 20px rgba(0, 0, 0, 0.25)',
      },
    },
  },
  plugins: [],
}
