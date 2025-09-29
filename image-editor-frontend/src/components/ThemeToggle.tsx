'use client'

import React, { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { FiSun, FiMoon } from 'react-icons/fi'

const ThemeToggle: React.FC = () => {
  const [mounted, setMounted] = useState(false)
  const { theme, resolvedTheme, setTheme } = useTheme()
  // console.log('[ThemeToggle] Initial theme:', theme, 'Resolved theme:', resolvedTheme);
  
  // After mounting, we can safely show the UI without hydration mismatch
  useEffect(() => {
    setMounted(true)
    // console.log('[ThemeToggle] Mounted');
  }, [])
  
  const toggleTheme = () => {
    // console.log('[ThemeToggle] toggleTheme called. Current resolvedTheme:', resolvedTheme);
    const newTheme = resolvedTheme === 'dark' ? 'light' : 'dark';
    // console.log('[ThemeToggle] Setting theme to:', newTheme);
    setTheme(newTheme)
  }
  
  // Don't render anything until mounted to prevent hydration mismatch
  if (!mounted) {
    return (
      <button 
        className="p-2 rounded-md bg-gray-200 dark:bg-gray-700"
        aria-label="Toggle theme"
      >
        <div className="w-5 h-5" />
      </button>
    )
  }
  
  // Use resolvedTheme which is more reliable than theme
  const isDark = resolvedTheme === 'dark'
  // console.log('[ThemeToggle] Rendering. isDark:', isDark, 'resolvedTheme:', resolvedTheme);
  
  return (
    <button
      onClick={toggleTheme}
      className="p-2 rounded-md transition-colors duration-200 ease-in-out
                bg-gray-200 dark:bg-gray-700
                text-gray-700 dark:text-gray-300
                hover:bg-gray-300 dark:hover:bg-gray-600
                focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-opacity-50"
      aria-label={`Switch to ${isDark ? 'light' : 'dark'} mode`}
    >
      {isDark ? (
        <FiSun className="w-5 h-5" />
      ) : (
        <FiMoon className="w-5 h-5" />
      )}
    </button>
  )
}

export default ThemeToggle
