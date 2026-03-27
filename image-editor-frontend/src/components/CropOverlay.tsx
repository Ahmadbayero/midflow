'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'
import { calculateLetterboxDimensions } from '@/utils/canvasTypes'

export type CropPreset = 'landscape' | 'portrait' | 'square' | 'freeform'

export type CropRect = {
  x: number
  y: number
  width: number
  height: number
}

type CropHandle = 'nw' | 'ne' | 'se' | 'sw'

type DragState =
  | {
      kind: 'move'
      pointerId: number
      startPoint: { x: number; y: number }
      startRect: CropRect
    }
  | {
      kind: 'create'
      pointerId: number
      anchor: { x: number; y: number }
    }
  | {
      kind: 'resize'
      pointerId: number
      handle: CropHandle
      anchor: { x: number; y: number }
    }
  | null

interface CropOverlayProps {
  imageWidth: number
  imageHeight: number
  cropRect: CropRect | null
  preset: CropPreset
  onCropRectChange: (next: CropRect) => void
}

const MIN_CROP_SIZE = 24
const HANDLE_SIZE = 12
const HANDLE_HIT_RADIUS = 16

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

const aspectRatioForPreset = (preset: CropPreset): number | null => {
  if (preset === 'landscape') return 16 / 9
  if (preset === 'portrait') return 9 / 16
  if (preset === 'square') return 1
  return null
}

const normalizeRect = (rect: CropRect, imageWidth: number, imageHeight: number): CropRect => {
  const width = clamp(Math.round(rect.width), MIN_CROP_SIZE, Math.max(MIN_CROP_SIZE, imageWidth))
  const height = clamp(Math.round(rect.height), MIN_CROP_SIZE, Math.max(MIN_CROP_SIZE, imageHeight))
  const x = clamp(Math.round(rect.x), 0, Math.max(0, imageWidth - width))
  const y = clamp(Math.round(rect.y), 0, Math.max(0, imageHeight - height))
  return { x, y, width, height }
}

const buildRectFromAnchor = (
  anchor: { x: number; y: number },
  point: { x: number; y: number },
  imageWidth: number,
  imageHeight: number,
  aspectRatio: number | null,
): CropRect => {
  const dx = point.x - anchor.x
  const dy = point.y - anchor.y
  const signX = dx >= 0 ? 1 : -1
  const signY = dy >= 0 ? 1 : -1
  let width = Math.max(MIN_CROP_SIZE, Math.abs(dx))
  let height = Math.max(MIN_CROP_SIZE, Math.abs(dy))

  if (aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    if (width / height > aspectRatio) {
      height = width / aspectRatio
    } else {
      width = height * aspectRatio
    }
  }

  const maxWidth = signX > 0 ? imageWidth - anchor.x : anchor.x
  const maxHeight = signY > 0 ? imageHeight - anchor.y : anchor.y

  width = Math.min(width, Math.max(MIN_CROP_SIZE, maxWidth))
  if (aspectRatio && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    height = width / aspectRatio
    if (height > maxHeight) {
      height = Math.max(MIN_CROP_SIZE, maxHeight)
      width = height * aspectRatio
    }
  } else {
    height = Math.min(height, Math.max(MIN_CROP_SIZE, maxHeight))
  }

  const x = signX > 0 ? anchor.x : anchor.x - width
  const y = signY > 0 ? anchor.y : anchor.y - height
  return normalizeRect({ x, y, width, height }, imageWidth, imageHeight)
}

const isPointInsideRect = (point: { x: number; y: number }, rect: { x: number; y: number; width: number; height: number }) => (
  point.x >= rect.x &&
  point.x <= rect.x + rect.width &&
  point.y >= rect.y &&
  point.y <= rect.y + rect.height
)

const CropOverlay: React.FC<CropOverlayProps> = ({ imageWidth, imageHeight, cropRect, preset, onCropRectChange }) => {
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const [overlaySize, setOverlaySize] = useState({ width: 0, height: 0 })
  const [dragState, setDragState] = useState<DragState>(null)

  useEffect(() => {
    const el = overlayRef.current
    if (!el) return
    const update = () => {
      setOverlaySize({ width: el.clientWidth, height: el.clientHeight })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const displayRect = useMemo(() => {
    if (!imageWidth || !imageHeight || !overlaySize.width || !overlaySize.height) {
      return null
    }
    const { drawWidth, drawHeight, offsetX, offsetY } = calculateLetterboxDimensions(
      imageWidth,
      imageHeight,
      overlaySize.width,
      overlaySize.height,
    )
    return {
      x: offsetX,
      y: offsetY,
      width: drawWidth,
      height: drawHeight,
    }
  }, [imageWidth, imageHeight, overlaySize.height, overlaySize.width])

  const screenRect = useMemo(() => {
    if (!displayRect || !cropRect || !imageWidth || !imageHeight) return null
    return {
      x: displayRect.x + (cropRect.x / imageWidth) * displayRect.width,
      y: displayRect.y + (cropRect.y / imageHeight) * displayRect.height,
      width: (cropRect.width / imageWidth) * displayRect.width,
      height: (cropRect.height / imageHeight) * displayRect.height,
    }
  }, [cropRect, displayRect, imageHeight, imageWidth])

  const handleCenters = useMemo(() => {
    if (!screenRect) return null
    return {
      nw: { x: screenRect.x, y: screenRect.y },
      ne: { x: screenRect.x + screenRect.width, y: screenRect.y },
      se: { x: screenRect.x + screenRect.width, y: screenRect.y + screenRect.height },
      sw: { x: screenRect.x, y: screenRect.y + screenRect.height },
    }
  }, [screenRect])

  const toLocalPoint = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = overlayRef.current?.getBoundingClientRect()
    if (!bounds) return null
    return {
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    }
  }

  const toImagePoint = (localPoint: { x: number; y: number }) => {
    if (!displayRect) return null
    if (!isPointInsideRect(localPoint, displayRect)) return null
    const x = ((localPoint.x - displayRect.x) / displayRect.width) * imageWidth
    const y = ((localPoint.y - displayRect.y) / displayRect.height) * imageHeight
    return {
      x: clamp(x, 0, imageWidth),
      y: clamp(y, 0, imageHeight),
    }
  }

  const handleAtPoint = (localPoint: { x: number; y: number }): CropHandle | null => {
    if (!handleCenters) return null
    for (const key of Object.keys(handleCenters) as CropHandle[]) {
      const pt = handleCenters[key]
      const dx = localPoint.x - pt.x
      const dy = localPoint.y - pt.y
      if (Math.sqrt(dx * dx + dy * dy) <= HANDLE_HIT_RADIUS) return key
    }
    return null
  }

  const resizeAnchorForHandle = (handle: CropHandle, rect: CropRect) => {
    if (handle === 'nw') return { x: rect.x + rect.width, y: rect.y + rect.height }
    if (handle === 'ne') return { x: rect.x, y: rect.y + rect.height }
    if (handle === 'se') return { x: rect.x, y: rect.y }
    return { x: rect.x + rect.width, y: rect.y }
  }

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!displayRect || !imageWidth || !imageHeight) return
    const localPoint = toLocalPoint(event)
    if (!localPoint || !isPointInsideRect(localPoint, displayRect)) return
    const imagePoint = toImagePoint(localPoint)
    if (!imagePoint) return

    const handle = handleAtPoint(localPoint)
    if (handle && cropRect) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragState({
        kind: 'resize',
        pointerId: event.pointerId,
        handle,
        anchor: resizeAnchorForHandle(handle, cropRect),
      })
      return
    }

    if (screenRect && cropRect && isPointInsideRect(localPoint, screenRect)) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragState({
        kind: 'move',
        pointerId: event.pointerId,
        startPoint: imagePoint,
        startRect: cropRect,
      })
      return
    }

    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragState({
      kind: 'create',
      pointerId: event.pointerId,
      anchor: imagePoint,
    })
    onCropRectChange(
      normalizeRect(
        { x: imagePoint.x, y: imagePoint.y, width: MIN_CROP_SIZE, height: MIN_CROP_SIZE },
        imageWidth,
        imageHeight,
      ),
    )
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState || dragState.pointerId !== event.pointerId) return
    const localPoint = toLocalPoint(event)
    if (!localPoint) return

    const clampedLocalPoint = displayRect
      ? {
          x: clamp(localPoint.x, displayRect.x, displayRect.x + displayRect.width),
          y: clamp(localPoint.y, displayRect.y, displayRect.y + displayRect.height),
        }
      : localPoint

    const imagePoint = toImagePoint(clampedLocalPoint)
    if (!imagePoint) return

    const aspectRatio = aspectRatioForPreset(preset)

    if (dragState.kind === 'move') {
      const dx = imagePoint.x - dragState.startPoint.x
      const dy = imagePoint.y - dragState.startPoint.y
      onCropRectChange(
        normalizeRect(
          {
            x: dragState.startRect.x + dx,
            y: dragState.startRect.y + dy,
            width: dragState.startRect.width,
            height: dragState.startRect.height,
          },
          imageWidth,
          imageHeight,
        ),
      )
      return
    }

    if (dragState.kind === 'create') {
      onCropRectChange(buildRectFromAnchor(dragState.anchor, imagePoint, imageWidth, imageHeight, aspectRatio))
      return
    }

    if (dragState.kind === 'resize') {
      onCropRectChange(buildRectFromAnchor(dragState.anchor, imagePoint, imageWidth, imageHeight, aspectRatio))
    }
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState || dragState.pointerId !== event.pointerId) return
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {}
    setDragState(null)
  }

  return (
    <div
      ref={overlayRef}
      className="absolute inset-0 z-20"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{ touchAction: 'none' }}
    >
      {displayRect && screenRect && cropRect && (
        <>
          <svg className="pointer-events-none absolute inset-0 h-full w-full">
            <path
              d={`M ${displayRect.x} ${displayRect.y} h ${displayRect.width} v ${displayRect.height} h ${-displayRect.width} Z M ${screenRect.x} ${screenRect.y} h ${screenRect.width} v ${screenRect.height} h ${-screenRect.width} Z`}
              fill="rgba(0,0,0,0.58)"
              fillRule="evenodd"
            />
          </svg>
          <div
            className="pointer-events-none absolute border-2 border-white shadow-[0_0_0_1px_rgba(255,255,255,0.15)]"
            style={{
              left: screenRect.x,
              top: screenRect.y,
              width: screenRect.width,
              height: screenRect.height,
            }}
          />
          {handleCenters && (Object.entries(handleCenters) as Array<[CropHandle, { x: number; y: number }]>).map(([key, point]) => (
            <div
              key={key}
              className="pointer-events-none absolute rounded-full border border-white bg-black/80"
              style={{
                left: point.x - HANDLE_SIZE / 2,
                top: point.y - HANDLE_SIZE / 2,
                width: HANDLE_SIZE,
                height: HANDLE_SIZE,
              }}
            />
          ))}
        </>
      )}
    </div>
  )
}

export default CropOverlay
