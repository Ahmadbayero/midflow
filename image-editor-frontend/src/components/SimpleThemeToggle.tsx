'use client'

import React, { useState, useEffect } from 'react'
import { MdLightMode, MdDarkMode } from 'react-icons/md'

const SimpleThemeToggle: React.FC = () => {
  const [isDark, setIsDark] = useState(false)
  const [mounted, setMounted] = useState(false)
  
  // Initialize on mount
  useEffect(() => {
    setMounted(true)
    // Check if dark mode is enabled in localStorage or user prefers dark
    const isDarkStored = localStorage.getItem('theme') === 'dark'
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    const initialDark = isDarkStored !== null ? isDarkStored : prefersDark
    
    setIsDark(initialDark)
    
    // Apply initial theme
    if (initialDark) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
  }, [])
  
  const toggleTheme = () => {
    const newIsDark = !isDark
    setIsDark(newIsDark)
    
    if (newIsDark) {
      document.documentElement.classList.add('dark')
      localStorage.setItem('theme', 'dark')
    } else {
      document.documentElement.classList.remove('dark')
      localStorage.setItem('theme', 'light')
    }
  }
  
  if (!mounted) return null
  
  return (
    <button
      onClick={toggleTheme}
      className="p-2 rounded-full transition-colors duration-200 ease-in-out
                text-gray-600 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700
                focus:outline-none focus:ring-2 focus:ring-primary-500"
      aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
    >
      {!isDark ? (
        <MdDarkMode className="w-5 h-5" />
      ) : (
        <MdLightMode className="w-5 h-5" />
      )}
    </button>
  )
}

export default SimpleThemeToggle
