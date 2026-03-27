'use client'

import React, { useEffect, useState, useRef } from 'react'
import { useTheme } from 'next-themes'
import { FiSun, FiMoon } from 'react-icons/fi'

type ThemeOption = 'light' | 'dark'

const themes: { value: ThemeOption; label: string; icon: React.ReactNode }[] = [
  { value: 'dark', label: 'Dark', icon: <FiMoon className="w-4 h-4" /> },
  { value: 'light', label: 'Light', icon: <FiSun className="w-4 h-4" /> },
]

const ThemeToggle: React.FC = () => {
  const [mounted, setMounted] = useState(false)
  const [isOpen, setIsOpen] = useState(false)
  const { theme, setTheme } = useTheme()
  const dropdownRef = useRef<HTMLDivElement>(null)
  
  useEffect(() => {
    setMounted(true)
  }, [])

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])
  
  if (!mounted) {
    return (
      <button 
        className="p-2 rounded-lg"
        style={{ background: 'var(--editor-bg-tertiary)' }}
        aria-label="Toggle theme"
      >
        <div className="w-5 h-5" />
      </button>
    )
  }
  
  const currentTheme = themes.find(t => t.value === theme) || themes[0]
  
  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 px-3 py-2 rounded-lg transition-all duration-200"
        style={{
          background: 'var(--editor-bg-tertiary)',
          color: 'var(--editor-text-primary)',
          border: '1px solid var(--editor-border)',
        }}
        aria-label="Select theme"
      >
        {currentTheme.icon}
        <span className="text-sm font-medium hidden sm:inline">{currentTheme.label}</span>
        <svg 
          className={`w-3 h-3 transition-transform ${isOpen ? 'rotate-180' : ''}`} 
          fill="none" 
          viewBox="0 0 24 24" 
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      
      {isOpen && (
        <div 
          className="absolute right-0 mt-2 w-36 rounded-lg shadow-lg z-50 overflow-hidden"
          style={{
            background: 'var(--editor-bg-elevated)',
            border: '1px solid var(--editor-border)',
            boxShadow: '0 10px 25px var(--editor-shadow)',
          }}
        >
          {themes.map((t) => (
            <button
              key={t.value}
              onClick={() => {
                setTheme(t.value)
                setIsOpen(false)
              }}
              className="w-full flex items-center gap-3 px-4 py-2.5 text-sm transition-colors"
              style={{
                background: theme === t.value ? 'var(--editor-accent-subtle)' : 'transparent',
                color: theme === t.value ? 'var(--editor-accent)' : 'var(--editor-text-secondary)',
              }}
              onMouseEnter={(e) => {
                if (theme !== t.value) {
                  e.currentTarget.style.background = 'var(--editor-bg-tertiary)'
                }
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = theme === t.value 
                  ? 'var(--editor-accent-subtle)' 
                  : 'transparent'
              }}
            >
              {t.icon}
              <span className="font-medium">{t.label}</span>
              {theme === t.value && (
                <svg className="w-4 h-4 ml-auto" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default ThemeToggle
