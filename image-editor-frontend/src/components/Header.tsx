'use client'

import React from 'react'
import Link from 'next/link'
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
    <header className="w-full py-3 px-6 flex items-center justify-between bg-gray-900 text-gray-100 border-b border-gray-800 shadow-md transition-all duration-200">
      <div className="flex items-center space-x-2">
        <Link href="/" className="flex items-center">
          <span className="sr-only">mediaFlow</span>
          <div className="relative h-8 w-8 mr-3">
            <div className="absolute inset-0 rounded-md bg-gray-700 flex items-center justify-center text-white font-bold">
              <FiEdit3 className="h-5 w-5" />
            </div>
          </div>
          <h1 className="text-xl font-bold text-gray-100">mediaFlow</h1>
        </Link>
      </div>
      
      <div className="flex items-center space-x-3">
        <nav className="hidden md:flex items-center space-x-1">
          <Link 
            href="/"
            className={`px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 flex items-center space-x-1
            ${pathname === '/' ? 'bg-gray-800 text-white' : 'text-gray-300 hover:text-white hover:bg-gray-800'}`}
          >
            <FiHome className="h-4 w-4" />
            <span>Home</span>
          </Link>
          {/* Show Dashboard only when user exists (signed-in or anonymous). Hide for new visitors. */}
          {!loading && user && (
            <Link 
              href="/dashboard" 
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors duration-150 flex items-center space-x-1
              ${pathname === '/dashboard' ? 'bg-gray-800 text-white' : 'text-gray-300 hover:text-white hover:bg-gray-800'}`}
            >
              <FiEdit3 className="h-4 w-4" />
              <span>Dashboard</span>
            </Link>
          )}
        </nav>
        
        {isEditor && (
          <button 
            onClick={onReset}
            className="px-3 py-2 rounded-md bg-gray-800 text-gray-100 hover:bg-gray-700 transition-colors duration-200 text-sm font-medium flex items-center gap-2"
          >
            <FiRefreshCw className="h-4 w-4" />
            <span className="hidden sm:inline">New Project</span>
          </button>
        )}
        
        {!loading && (!user || isAnonymous) && (
          <Link
            href="/auth"
            className="px-3 py-2 rounded-md bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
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
