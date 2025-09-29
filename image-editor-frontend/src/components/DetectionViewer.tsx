import React, { useState, useRef, useEffect } from 'react';
import axios from 'axios';

interface BoundingBox {
  box_2d: [number, number, number, number];
  label: string;
}

interface DetectionViewerProps {
  imageSrc: string;
  onDetect?: (objects: BoundingBox[]) => void;
}

const DetectionViewer: React.FC<DetectionViewerProps> = ({ imageSrc, onDetect }) => {
  const [detectedObjects, setDetectedObjects] = useState<BoundingBox[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [instruction, setInstruction] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });

  // Handle detection request
  const handleDetect = async () => {
    if (!instruction.trim() || !imageSrc) return;
    
    setIsLoading(true);
    
    try {
      // Extract just the filename from the full path
      const filename = imageSrc.split('/').pop();
      
      // Make the detection request to your backend
      const response = await axios.post('/api/processing/edit', {
        instruction: `detect ${instruction}`,
        filename: filename,
        llm_model: 'gpt-4o' // You can make this configurable
      });
      
      if (response.data.success && response.data.detected_objects) {
        setDetectedObjects(response.data.detected_objects);
        if (onDetect) {
          onDetect(response.data.detected_objects);
        }
      }
    } catch (error) {
      console.error('Detection error:', error);
    } finally {
      setIsLoading(false);
    }
  };
  
  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.target as HTMLImageElement;
    setImageSize({
      width: img.naturalWidth,
      height: img.naturalHeight
    });
    setImageLoaded(true);
  };

  // Format bounding box for CSS display using percentage values
  // This is the key part that mimics the spatial-understanding approach
  const formatBoundingBox = (box: [number, number, number, number]) => {
    // Box format is [ymin, xmin, ymax, xmax]
    const [ymin, xmin, ymax, xmax] = box;
    
    // Calculate dimensions based on the original image size
    const x = xmin / imageSize.width;
    const y = ymin / imageSize.height;
    const width = (xmax - xmin) / imageSize.width;
    const height = (ymax - ymin) / imageSize.height;
    
    return {
      left: `${x * 100}%`,
      top: `${y * 100}%`,
      width: `${width * 100}%`,
      height: `${height * 100}%`
    };
  };

  return (
    <div className="flex flex-col h-full">
      <div className="mb-4 flex flex-row space-x-2">
        <input
          type="text"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="What would you like to detect?"
          className="flex-grow p-2 border rounded"
        />
        <button
          onClick={handleDetect}
          disabled={isLoading || !instruction.trim()}
          className={`px-4 py-2 rounded ${
            isLoading ? 'bg-gray-400' : 'bg-blue-500 hover:bg-blue-600'
          } text-white`}
        >
          {isLoading ? 'Detecting...' : 'Detect'}
        </button>
      </div>
      
      <div ref={containerRef} className="relative border rounded overflow-hidden flex-grow">
        {/* This div acts as the container with proper aspect ratio */}
        <div className="relative" style={{ width: '100%', height: '100%' }}>
          <img
            src={imageSrc}
            alt="Detection image"
            className="w-full h-full object-contain"
            onLoad={handleImageLoad}
          />
          
          {/* Overlay for bounding boxes */}
          {imageLoaded && detectedObjects.map((obj, index) => {
            const boxStyles = formatBoundingBox(obj.box_2d);
            return (
              <div
                key={index}
                className="absolute border-2 border-blue-500"
                style={boxStyles}
              >
                <div className="absolute top-0 left-0 bg-blue-500 text-white px-1 text-sm max-w-full truncate">
                  {obj.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      
      {detectedObjects.length > 0 && (
        <div className="mt-4">
          <h3 className="font-bold">Detected {detectedObjects.length} objects:</h3>
          <ul className="list-disc pl-5">
            {detectedObjects.map((obj, index) => (
              <li key={index}>{obj.label}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default DetectionViewer;
