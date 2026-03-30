'use client'

import React from 'react'
import { BiSelection, BiSquare } from 'react-icons/bi';
import { MdCrop, MdOutlineAutoFixHigh } from 'react-icons/md';
import { BsImages } from 'react-icons/bs'; // Added for Media button
import { FiScissors } from 'react-icons/fi'; // Added for Cutout tool

interface ToolbarProps {
  activeTool: string
  onToolChange: (tool: string) => void
  onToggleMediaPanel?: () => void; // Added new prop
  disabled?: boolean
}

const Toolbar: React.FC<ToolbarProps> = ({ 
  activeTool, 
  onToolChange, 
  onToggleMediaPanel, // Added new prop
  disabled = false 
}) => {
  const tools = [
    // { id: 'select', icon: BiSelection, label: 'Select' },
    { id: 'rectangle', icon: BiSquare, label: 'Box' },
    { id: 'crop', icon: MdCrop, label: 'Crop' },
    { id: 'object', icon: MdOutlineAutoFixHigh, label: 'Object' },
    // { id: 'cutout', icon: FiScissors, label: 'Cutout' }, // Added Cutout tool
    // Note: The 'media' button doesn't change the 'activeTool' state, it toggles a panel.
    // So, it's handled slightly differently or could be a separate button element if styling needs to differ.
  ];

  const mediaButton = {
    id: 'media-library',
    icon: BsImages,
    label: 'Media',
    action: onToggleMediaPanel
  };

  return (
    <div className="h-full p-2 flex flex-col items-center justify-start pt-4 space-y-2" style={{ color: 'var(--editor-text-primary)' }}>
      {/* Regular tools */}
      {tools.map((tool) => (
        <button
          key={tool.id}
          onClick={() => onToolChange(tool.id)}
          disabled={disabled}
          className={`w-12 h-12 flex flex-col items-center justify-center rounded-xl transition-all duration-200 
            ${activeTool === tool.id 
              ? 'bg-gradient-to-r from-violet-500 to-fuchsia-500 text-white shadow-lg shadow-violet-500/25'
              : 'hover:bg-black/5 dark:hover:bg-white/[0.05]'
            } 
            ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          style={activeTool === tool.id ? undefined : { color: 'var(--editor-text-secondary)' }}
          title={tool.label}
        >
          <tool.icon className="h-5 w-5" />
          <span className="text-[9px] mt-1 font-medium">{tool.label}</span>
        </button>
      ))}

      {/* Media Library Button */}
      {mediaButton.action && (
        <button
          key={mediaButton.id}
          onClick={mediaButton.action}
          disabled={disabled}
          className={`w-12 h-12 flex flex-col items-center justify-center rounded-xl transition-all duration-200 
            hover:bg-black/5 dark:hover:bg-white/[0.05] 
            ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          style={{ color: 'var(--editor-text-secondary)' }}
          title={mediaButton.label}
        >
          <mediaButton.icon className="h-5 w-5" />
          <span className="text-[9px] mt-1 font-medium">{mediaButton.label}</span>
        </button>
      )}
    </div>
  );
};

export default Toolbar;
