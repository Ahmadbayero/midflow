'use client'

import React, { useState, useCallback } from 'react'
import { useDropzone } from 'react-dropzone'
import axios from 'axios'
import { MediaFile } from '@/types/media'
import { FiUpload, FiImage, FiCheck } from 'react-icons/fi'

interface UploadPanelProps {
  onUploadSuccess: (mediaFile: MediaFile) => void
}

const UploadPanel: React.FC<UploadPanelProps> = ({ onUploadSuccess }) => {
  const [isUploading, setIsUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadError, setUploadError] = useState<string | null>(null)
  
  const onDrop = useCallback(async (acceptedFiles: File[]) => {
    if (acceptedFiles.length === 0) return

    // Limit to 10 files on client-side
    const files = acceptedFiles.slice(0, 10)

    setIsUploading(true)
    setUploadProgress(0)
    setUploadError(null)

    try {
      const endpoint = '/api/uploads/'
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        const formData = new FormData()
        formData.append('file', file)

        console.log(`Uploading ${i + 1}/${files.length} size ${(file.size / (1024 * 1024)).toFixed(2)}MB to ${endpoint}`)

        try {
          const response = await axios.post(endpoint, formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
            timeout: 300000, // 5 min
            onUploadProgress: (progressEvent) => {
              if (progressEvent.total) {
                const progress = Math.round((progressEvent.loaded * 100) / progressEvent.total)
                setUploadProgress(progress)
              }
            },
          })
          onUploadSuccess(response.data)
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('credits-updated'))
          }
        } catch (error: any) {
          console.error('Upload error:', error)
          const status = error?.response?.status
          const details = error?.response?.data?.details || error?.response?.data?.error
          const errorMessage = details || error.message || 'Failed to upload the file. Please try again.'
          setUploadError(errorMessage)
          alert('Failed to upload: ' + errorMessage)
          // If server enforces guest upload limit, stop further uploads
          if (status === 403 && typeof details === 'string' && details.toLowerCase().includes('upload limit')) {
            break
          }
        }
      }
    } finally {
      setIsUploading(false)
    }
  }, [onUploadSuccess])
  
  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'image/*': ['.jpg', '.jpeg', '.png', '.webp'],
    },
    maxFiles: 10,
    disabled: isUploading
  })
  
  return (
    <div 
      {...getRootProps()} 
      className={`
        w-full p-10 rounded-xl border-2 border-dashed transition-all duration-200 cursor-pointer
        ${isDragActive 
          ? 'border-primary-400 dark:border-primary-500 bg-primary-50/40 dark:bg-primary-900/20' 
          : 'border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark hover:bg-gray-50 dark:hover:bg-gray-800/50'
        }
        ${isUploading ? 'pointer-events-none opacity-80' : 'opacity-100'}
      `}
    >
      <input {...getInputProps()} />
      
      <div className="flex flex-col items-center justify-center text-center">
        {isUploading ? (
          <div className="w-full max-w-xs">
            <div className="flex items-center justify-center mb-2">
              {uploadProgress === 100 ? (
                <div className="w-12 h-12 rounded-full bg-primary-100 dark:bg-primary-900 flex items-center justify-center text-primary-500 dark:text-primary-300">
                  <FiCheck className="w-6 h-6" />
                </div>
              ) : (
                <div className="relative w-12 h-12">
                  <svg className="w-12 h-12 animate-spin" viewBox="0 0 24 24">
                    <circle 
                      className="opacity-25" 
                      cx="12" 
                      cy="12" 
                      r="10" 
                      stroke="currentColor" 
                      strokeWidth="4" 
                      fill="none" 
                    />
                    <path 
                      className="opacity-75" 
                      fill="currentColor" 
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" 
                    />
                  </svg>
                </div>
              )}
            </div>
            
            <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5 mb-2">
              <div 
                className="bg-primary-500 h-2.5 rounded-full transition-all duration-200" 
                style={{ width: `${uploadProgress}%` }} 
              />
            </div>
            
            <p className="text-gray-600 dark:text-gray-300 text-sm">
              {uploadProgress === 100 ? 'Processing...' : `Uploading... ${uploadProgress}%`}
            </p>
          </div>
        ) : (
          <>
            <div className="w-16 h-16 mb-4 rounded-full bg-primary-100 dark:bg-primary-900 flex items-center justify-center text-primary-500 dark:text-primary-300">
              <FiUpload className="w-6 h-6" />
            </div>
            
            <h2 className="text-xl font-medium mb-2 text-gray-800 dark:text-gray-100">
              {isDragActive ? 'Drop your media here' : 'Upload your media'}
            </h2>
            
            <p className="text-gray-500 dark:text-gray-400 mb-4 max-w-md">
              Drag and drop up to 10 image files, or click to browse
            </p>
            
            <div className="flex items-center space-x-4 text-sm text-gray-500 dark:text-gray-400">
              <div className="flex items-center">
                <FiImage className="mr-1" />
                <span>Images</span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export default UploadPanel
