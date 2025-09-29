'use client'

import React from 'react'
import { BiSelection, BiSquare } from 'react-icons/bi';
import { MdOutlineAutoFixHigh } from 'react-icons/md';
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
    { id: 'select', icon: BiSelection, label: 'Select' },
    { id: 'rectangle', icon: BiSquare, label: 'Rectangle' },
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
    <div className="h-full p-3 flex flex-col items-center justify-start pt-6 space-y-5">
      {/* Regular tools */}
      {tools.map((tool) => (
        <button
          key={tool.id}
          onClick={() => onToolChange(tool.id)}
          disabled={disabled}
          className={`w-12 h-12 flex flex-col items-center justify-center rounded-lg transition-all duration-200 
            ${activeTool === tool.id 
              ? 'bg-primary-600 text-white'
              : 'text-gray-400 dark:text-gray-300 hover:bg-gray-800 dark:hover:bg-gray-800 hover:text-white'
            } 
            ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          title={tool.label}
        >
          <tool.icon className="h-5 w-5" />
          <span className="text-[10px] mt-1 font-medium">{tool.label}</span>
        </button>
      ))}

      {/* Media Library Button */}
      {mediaButton.action && (
        <button
          key={mediaButton.id}
          onClick={mediaButton.action}
          disabled={disabled}
          className={`w-12 h-12 flex flex-col items-center justify-center rounded-lg transition-all duration-200 
            text-gray-400 dark:text-gray-300 hover:bg-gray-800 dark:hover:bg-gray-800 hover:text-white 
            ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
          title={mediaButton.label}
        >
          <mediaButton.icon className="h-5 w-5" />
          <span className="text-[10px] mt-1 font-medium">{mediaButton.label}</span>
        </button>
      )}
    </div>
  );
};

export default Toolbar;
