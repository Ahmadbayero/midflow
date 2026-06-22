'use client'

import { useEffect, useRef } from 'react'

export default function SocialBar() {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const script = document.createElement('script')
    script.src = 'https://pl29847408.effectivecpmnetwork.com/d1/f9/58/d1f9586b2df05455d801c11de5fe1356.js'
    script.async = true
    containerRef.current.appendChild(script)
  }, [])

  return <div ref={containerRef} />
}
