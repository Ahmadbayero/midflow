'use client'

import React from 'react'
import Link from 'next/link'
import ThemeToggle from './ThemeToggle'
import { FiRefreshCw, FiHome, FiEdit3 } from 'react-icons/fi'
import { usePathname, useRouter } from 'next/navigation'
import { useAuth } from '@/context/AuthProvider'

interface HeaderProps {
  onReset: () => void
}

const Header: React.FC<HeaderProps> = ({ onReset }) => {
  const pathname = usePathname();
  const isEditor = pathname === '/editor';
  const { user, signOut, loading, isAnonymous } = useAuth();
  const router = useRouter();
  
  return (
    <header className="w-full py-3 px-6 flex items-center justify-between bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 shadow-md transition-all duration-200">
      <div className="flex items-center space-x-2">
        <Link href="/" className="flex items-center">
          <span className="sr-only">AI Media Editor</span>
          <div className="relative h-8 w-8 mr-3">
            <div className="absolute inset-0 rounded-md bg-gradient-to-br from-indigo-600 to-purple-600 flex items-center justify-center text-white font-bold">
              <FiEdit3 className="h-5 w-5" />
            </div>
          </div>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white">
            <span className="bg-clip-text text-transparent bg-gradient-to-r from-indigo-600 to-purple-600">
              SelectionTool
            </span>
          </h1>
        </Link>
      </div>
      
      <div className="flex items-center space-x-3">
        <nav className="hidden md:flex items-center space-x-1">
          <Link 
            href="/"
            className={`px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 flex items-center space-x-1
            ${pathname === '/' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300' : 'text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700'}`}
          >
            <FiHome className="h-4 w-4" />
            <span>Home</span>
          </Link>
          {/* Show Dashboard only when user exists (signed-in or anonymous). Hide for new visitors. */}
          {!loading && user && (
            <Link 
              href="/dashboard" 
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 flex items-center space-x-1
              ${pathname === '/dashboard' ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300' : 'text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700'}`}
            >
              <FiEdit3 className="h-4 w-4" />
              <span>Dashboard</span>
            </Link>
          )}
        </nav>
        
        {isEditor && (
          <button 
            onClick={onReset}
            className="px-3 py-2 rounded-md bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200 text-sm font-medium flex items-center gap-2"
          >
            <FiRefreshCw className="h-4 w-4" />
            <span className="hidden sm:inline">New Project</span>
          </button>
        )}
        <ThemeToggle />

        {!loading && (!user || isAnonymous) && (
          <Link
            href="/auth"
            className="px-3 py-2 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium"
          >
            Sign in
          </Link>
        )}

        {!loading && user && !isAnonymous && (
          <div className="flex items-center gap-3">
            <div className="px-3 py-2 text-sm text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 rounded-md">
              {user.email}
            </div>
            <button
              onClick={async () => { await signOut(); router.push('/auth'); }}
              className="px-3 py-2 rounded-md border border-gray-300 dark:border-gray-600 text-sm hover:bg-gray-100 dark:hover:bg-gray-700"
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  )
}

export default Header
