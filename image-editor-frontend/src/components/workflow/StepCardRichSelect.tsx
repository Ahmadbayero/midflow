import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';

export type RichSelectOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

export type RichSelectGroup = {
  key: string;
  label: string;
  items: RichSelectOption[];
};

export type RichSelectProps = {
  id?: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  options?: RichSelectOption[];
  groups?: RichSelectGroup[];
  disabled?: boolean;
  className?: string;
  dense?: boolean;
  menuPlacement?: 'auto' | 'top' | 'bottom';
  menuWidth?: number;
  appearance?: 'default' | 'dock';
};

export function StepCardRichSelect({
  id,
  value,
  placeholder,
  onChange,
  options,
  groups,
  disabled = false,
  className,
  dense = false,
  menuPlacement = 'auto',
  menuWidth,
  appearance = 'default',
}: RichSelectProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const isDockAppearance = appearance === 'dock';

  const flatOptions = useMemo(() => {
    if (Array.isArray(groups) && groups.length > 0) {
      return groups.flatMap((group) => group.items);
    }
    return Array.isArray(options) ? options : [];
  }, [groups, options]);

  const selectedOption = useMemo(() => {
    return flatOptions.find((option) => option.value === value) || null;
  }, [flatOptions, value]);

  const updateMenuPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;

    const viewportPadding = 12;
    const menuGap = 6;
    const preferredWidth = typeof menuWidth === 'number' && Number.isFinite(menuWidth)
      ? menuWidth
      : Math.max(rect.width, dense ? 290 : 520);
    const width = Math.min(preferredWidth, window.innerWidth - viewportPadding * 2);
    const left = Math.min(Math.max(viewportPadding, rect.left), window.innerWidth - width - viewportPadding);

    const preferredMaxHeight = dense ? 360 : 440;
    const minVisibleHeight = dense ? 160 : 220;
    const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - menuGap - viewportPadding);
    const spaceAbove = Math.max(0, rect.top - menuGap - viewportPadding);
    const resolvedPlacement = menuPlacement === 'auto'
      ? ((spaceBelow >= minVisibleHeight || spaceBelow >= spaceAbove) ? 'bottom' : 'top')
      : menuPlacement;

    const maxHeight = Math.max(
      120,
      Math.min(preferredMaxHeight, resolvedPlacement === 'bottom' ? spaceBelow : spaceAbove),
    );
    if (resolvedPlacement === 'bottom') {
      setMenuStyle({
        position: 'fixed',
        top: rect.bottom + menuGap,
        bottom: 'auto',
        left,
        width,
        maxHeight,
        overflowY: 'auto',
      });
      return;
    }

    setMenuStyle({
      position: 'fixed',
      top: 'auto',
      bottom: Math.max(viewportPadding, window.innerHeight - rect.top + menuGap),
      left,
      width,
      maxHeight,
      overflowY: 'auto',
    });
  }, [dense, menuPlacement, menuWidth]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;

    updateMenuPosition();

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleViewportChange = () => updateMenuPosition();

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open, updateMenuPosition]);

  return (
    <>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        className={cn(
          'w-full text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
          dense ? 'min-h-[36px] px-3 py-1.5' : 'min-h-[50px] px-3 py-2',
          'focus:outline-none focus:ring-2 focus:ring-white/10',
          isDockAppearance ? 'editor-dock-control' : '',
          className,
        )}
        style={isDockAppearance ? undefined : {
          background: 'var(--editor-bg-secondary)',
        }}
      >
        <span className={cn('flex items-center gap-3', dense ? 'min-h-[28px] justify-between' : 'min-h-[44px]')}>
          <span className={cn('min-w-0 flex-1', dense ? 'flex items-center' : '')}>
            <span
              className={cn(dense ? 'text-[13px]' : 'text-[15px]', 'block truncate font-medium')}
              style={{ color: selectedOption ? 'var(--editor-text-primary)' : 'var(--editor-text-muted)' }}
            >
              {selectedOption?.label || placeholder}
            </span>
            {!dense && selectedOption?.description ? (
              <span className="mt-0.5 block truncate text-xs" style={{ color: 'var(--editor-text-muted)' }}>{selectedOption.description}</span>
            ) : !dense ? (
              <span className="mt-0.5 block truncate text-xs text-transparent select-none">.</span>
            ) : null}
          </span>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn('shrink-0 transition-transform', open ? 'rotate-180' : 'rotate-0')}
            style={{ color: 'var(--editor-text-secondary)' }}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {mounted && open && createPortal(
        <div
          ref={menuRef}
          className={cn('scrollbar-hide overflow-y-auto overscroll-contain rounded-2xl shadow-2xl backdrop-blur-md', isDockAppearance ? 'editor-dock-panel' : '')}
          style={{
            ...menuStyle,
            zIndex: 80,
            background: isDockAppearance ? undefined : 'var(--editor-bg-elevated)',
            color: 'var(--editor-text-primary)',
          }}
        >
          <div className="px-1 py-1.5">
            {(Array.isArray(groups) && groups.length > 0 ? groups : [{ key: 'default', label: '', items: flatOptions }]).map((group) => (
              <div key={group.key} className="pb-1 last:pb-0">
                {group.label ? (
                  <div className="px-3 pb-1.5 pt-2 text-[11px] font-medium uppercase tracking-[0.12em]" style={{ color: 'var(--editor-text-muted)' }}>
                    {group.label}
                  </div>
                ) : null}
                <div className="space-y-0.5">
                  {group.items.map((option) => {
                    const isSelected = option.value === value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={option.disabled}
                        onClick={() => {
                          if (option.disabled) return;
                          onChange(option.value);
                          setOpen(false);
                        }}
                        className={cn(
                          'flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
                          option.disabled ? 'cursor-not-allowed opacity-45' : '',
                        )}
                        style={{
                          background: isSelected
                            ? (isDockAppearance
                              ? 'linear-gradient(180deg, color-mix(in srgb, var(--editor-bg-elevated) 88%, transparent) 0%, color-mix(in srgb, var(--editor-accent-muted) 7%, var(--editor-bg-elevated)) 100%)'
                              : 'var(--editor-accent-subtle)')
                            : 'transparent',
                          border: isDockAppearance && isSelected
                            ? '1px solid color-mix(in srgb, var(--editor-accent-muted) 18%, var(--editor-border-hover))'
                            : '1px solid transparent',
                          boxShadow: isDockAppearance && isSelected
                            ? 'inset 0 1px 0 rgba(255, 255, 255, 0.05), 0 8px 20px rgba(0, 0, 0, 0.16)'
                            : 'none',
                        }}
                        onMouseEnter={(event) => {
                          if (option.disabled || isSelected) return;
                          event.currentTarget.style.background = isDockAppearance
                            ? 'color-mix(in srgb, var(--editor-bg-elevated) 82%, transparent)'
                            : 'var(--editor-bg-tertiary)';
                          if (isDockAppearance) {
                            event.currentTarget.style.border = '1px solid color-mix(in srgb, var(--editor-accent-muted) 18%, var(--editor-border-hover))';
                          }
                        }}
                        onMouseLeave={(event) => {
                          if (option.disabled) return;
                          event.currentTarget.style.background = isSelected
                            ? (isDockAppearance
                              ? 'linear-gradient(180deg, color-mix(in srgb, var(--editor-bg-elevated) 88%, transparent) 0%, color-mix(in srgb, var(--editor-accent-muted) 7%, var(--editor-bg-elevated)) 100%)'
                              : 'var(--editor-accent-subtle)')
                            : 'transparent';
                          event.currentTarget.style.border = isDockAppearance && isSelected
                            ? '1px solid color-mix(in srgb, var(--editor-accent-muted) 18%, var(--editor-border-hover))'
                            : '1px solid transparent';
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium" style={{ color: 'var(--editor-text-primary)' }}>
                            {option.label}
                          </div>
                          {option.description ? (
                            <div className="mt-0.5 text-xs" style={{ color: 'var(--editor-text-muted)' }}>
                              {option.description}
                            </div>
                          ) : null}
                        </div>
                        {isSelected ? (
                          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0" style={{ color: isDockAppearance ? 'var(--editor-text-primary)' : 'var(--editor-accent)' }}>
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
