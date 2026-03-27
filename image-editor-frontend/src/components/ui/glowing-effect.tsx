"use client";

import { memo, useCallback, useEffect, useRef, type CSSProperties } from "react";

import { cn } from "@/lib/utils";

interface GlowingEffectProps {
  blur?: number;
  inactiveZone?: number;
  proximity?: number;
  spread?: number;
  variant?: "default" | "white";
  className?: string;
  disabled?: boolean;
  movementDuration?: number;
  borderWidth?: number;
}

const GlowingEffect = memo(
  ({
    blur = 0,
    inactiveZone = 0.65,
    proximity = 64,
    spread = 38,
    variant = "default",
    className,
    movementDuration = 0.18,
    borderWidth = 2,
    disabled = false,
  }: GlowingEffectProps) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const lastPosition = useRef({ x: 0, y: 0 });
    const frameRef = useRef<number | null>(null);
    const angleFrameRef = useRef<number | null>(null);
    const currentAngleRef = useRef(0);
    const targetAngleRef = useRef(0);

    const tickAngle = useCallback(() => {
      const element = containerRef.current;
      if (!element) {
        angleFrameRef.current = null;
        return;
      }

      const current = currentAngleRef.current;
      const target = targetAngleRef.current;
      const angleDiff = ((target - current + 180) % 360) - 180;
      const smoothing = Math.max(0.08, Math.min(0.35, 1 / (movementDuration * 60)));
      const next = current + angleDiff * smoothing;

      currentAngleRef.current = next;
      element.style.setProperty("--start", String(next));

      if (Math.abs(angleDiff) > 0.15) {
        angleFrameRef.current = requestAnimationFrame(tickAngle);
      } else {
        currentAngleRef.current = target;
        element.style.setProperty("--start", String(target));
        angleFrameRef.current = null;
      }
    }, [movementDuration]);

    const handleMove = useCallback(
      (point?: { x: number; y: number }) => {
        if (!containerRef.current) return;

        if (frameRef.current) {
          cancelAnimationFrame(frameRef.current);
        }

        frameRef.current = requestAnimationFrame(() => {
          const element = containerRef.current;
          if (!element) return;

          const { left, top, width, height } = element.getBoundingClientRect();
          const mouseX = point?.x ?? lastPosition.current.x;
          const mouseY = point?.y ?? lastPosition.current.y;

          if (point) {
            lastPosition.current = { x: mouseX, y: mouseY };
          }

          const centerX = left + width * 0.5;
          const centerY = top + height * 0.5;
          const distanceFromCenter = Math.hypot(mouseX - centerX, mouseY - centerY);
          const inactiveRadius = 0.5 * Math.min(width, height) * inactiveZone;

          if (distanceFromCenter < inactiveRadius) {
            element.style.setProperty("--active", "0");
            return;
          }

          const isActive =
            mouseX > left - proximity &&
            mouseX < left + width + proximity &&
            mouseY > top - proximity &&
            mouseY < top + height + proximity;

          element.style.setProperty("--active", isActive ? "1" : "0");

          if (!isActive) return;

          const rawTarget = (180 * Math.atan2(mouseY - centerY, mouseX - centerX)) / Math.PI + 90;
          const current = currentAngleRef.current;
          const angleDiff = ((rawTarget - current + 180) % 360) - 180;
          targetAngleRef.current = current + angleDiff;

          if (!angleFrameRef.current) {
            angleFrameRef.current = requestAnimationFrame(tickAngle);
          }
        });
      },
      [inactiveZone, proximity, tickAngle]
    );

    useEffect(() => {
      if (disabled) return;

      const onPointerMove = (event: PointerEvent) => {
        handleMove({ x: event.clientX, y: event.clientY });
      };
      const onScroll = () => handleMove();

      document.body.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("scroll", onScroll, { passive: true });
      window.addEventListener("resize", onScroll, { passive: true });

      return () => {
        if (frameRef.current) {
          cancelAnimationFrame(frameRef.current);
          frameRef.current = null;
        }
        if (angleFrameRef.current) {
          cancelAnimationFrame(angleFrameRef.current);
          angleFrameRef.current = null;
        }
        document.body.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("scroll", onScroll);
        window.removeEventListener("resize", onScroll);
      };
    }, [disabled, handleMove]);

    if (disabled) return null;

    const arcGradient =
      variant === "white"
        ? `conic-gradient(
            from calc((var(--start) - ${spread}) * 1deg),
            transparent 0deg,
            rgba(255, 255, 255, 0.8) ${Math.max(10, spread * 0.7)}deg,
            transparent ${spread * 2}deg
          )`
        : `conic-gradient(
            from calc((var(--start) - ${spread}) * 1deg),
            transparent 0deg,
            var(--editor-accent) ${Math.max(8, spread * 0.45)}deg,
            var(--editor-gradient-end) ${Math.max(12, spread * 0.95)}deg,
            var(--editor-accent-hover) ${Math.max(16, spread * 1.45)}deg,
            transparent ${spread * 2}deg
          )`;

    return (
      <div
        ref={containerRef}
        style={
          {
            "--blur": `${blur}px`,
            "--start": "0",
            "--active": "0",
          } as CSSProperties
        }
        className={cn(
          "pointer-events-none absolute inset-0 z-[1] rounded-[inherit] opacity-100 transition-opacity",
          blur > 0 && "blur-[var(--blur)]",
          className
        )}
      >
        <div
          className="absolute inset-0 rounded-[inherit] transition-opacity duration-300"
          style={
            {
              opacity: "calc(var(--active) * 0.45)",
              padding: `${Math.max(1, borderWidth * 0.75)}px`,
              background: arcGradient,
              filter: "saturate(0.85)",
              WebkitMask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
              mask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
              WebkitMaskComposite: "xor",
              maskComposite: "exclude",
            } as CSSProperties
          }
        />
      </div>
    );
  }
);

GlowingEffect.displayName = "GlowingEffect";

export { GlowingEffect };
