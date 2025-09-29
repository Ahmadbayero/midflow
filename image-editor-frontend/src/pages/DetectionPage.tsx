// import React, { useState, useEffect } from 'react';
// import { useParams, useNavigate } from 'react-router-dom';
// import axios from 'axios';
// import DetectionViewer from '../components/DetectionViewer';

// const DetectionPage: React.FC = () => {
//   const [currentImage, setCurrentImage] = useState<string | null>(null);
//   const [images, setImages] = useState<string[]>([]);
//   const [loading, setLoading] = useState(true);
//   const { id } = useParams<{ id: string }>();
//   const navigate = useNavigate();

//   // Fetch available images
//   useEffect(() => {
//     const fetchImages = async () => {
//       try {
//         const response = await axios.get('/api/media/list');
//         if (response.data && response.data.media) {
//           const mediaFiles = response.data.media
//             .filter((file: any) => file.file_type === 'image')
//             .map((file: any) => ({
//               id: file.id,
//               path: file.file_path
//             }));
          
//           setImages(mediaFiles);
          
//           // If an ID was provided in the URL, select that image
//           if (id) {
//             const selectedImage = mediaFiles.find((img: any) => img.id === id);
//             if (selectedImage) {
//               setCurrentImage(selectedImage.path);
//             }
//           } else if (mediaFiles.length > 0) {
//             // Otherwise, select the first image
//             setCurrentImage(mediaFiles[0].path);
//           }
//         }
//       } catch (error) {
//         console.error('Error fetching images:', error);
//       } finally {
//         setLoading(false);
//       }
//     };

//     fetchImages();
//   }, [id]);

//   // Handle image selection
//   const handleImageSelect = (imagePath: string) => {
//     setCurrentImage(imagePath);
//   };

//   if (loading) {
//     return <div className="flex justify-center items-center h-screen">Loading...</div>;
//   }

//   return (
//     <div className="container mx-auto p-4 h-screen flex flex-col">
//       <div className="flex justify-between items-center mb-4">
//         <h1 className="text-2xl font-bold">Object Detection Viewer</h1>
//         <button 
//           onClick={() => navigate('/')}
//           className="px-4 py-2 bg-gray-200 rounded hover:bg-gray-300"
//         >
//           Back to Editor
//         </button>
//       </div>
      
//       <div className="flex flex-1 gap-4 overflow-hidden">
//         {/* Sidebar with image thumbnails */}
//         <div className="w-1/4 overflow-y-auto border rounded p-2">
//           <h2 className="font-bold mb-2">Your Images</h2>
//           {images.length === 0 ? (
//             <p>No images found. Upload some in the main editor.</p>
//           ) : (
//             <div className="grid grid-cols-2 gap-2">
//               {images.map((img: any) => (
//                 <div 
//                   key={img.id}
//                   onClick={() => handleImageSelect(img.path)}
//                   className={`cursor-pointer border rounded overflow-hidden ${
//                     currentImage === img.path ? 'border-blue-500 border-2' : 'border-gray-200'
//                   }`}
//                 >
//                   <img 
//                     src={img.path} 
//                     alt="Thumbnail" 
//                     className="w-full h-24 object-cover"
//                   />
//                 </div>
//               ))}
//             </div>
//           )}
//         </div>
        
//         {/* Main content with detection viewer */}
//         <div className="flex-1 flex flex-col">
//           {currentImage ? (
//             <DetectionViewer imageSrc={currentImage} />
//           ) : (
//             <div className="flex items-center justify-center h-full">
//               <p>Select an image to begin object detection</p>
//             </div>
//           )}
//         </div>
//       </div>
//     </div>
//   );
// };

// export default DetectionPage;
