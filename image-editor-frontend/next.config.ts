/** @type {import('next').NextConfig} */
const nextConfig = {
  eslint: {
    ignoreDuringBuilds: true,
  },
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production'
      ? { exclude: ['error', 'warn'] }
      : false,
  },
  transpilePackages: ['konva', 'react-konva'],
  webpack: (config: any) => {
    // Use our empty canvas shim instead of trying to load the Node.js canvas module
    config.resolve.alias = {
      ...config.resolve.alias,
      'canvas': require.resolve('./src/shims/canvas.js'),
    };
    
    return config;
  },
  async rewrites() {
    return [
      // NOTE: Do NOT proxy /api/* anymore – our App Router API routes under
      // src/app/api/* implement Celery task queueing and polling. A blanket
      // rewrite here would bypass them and hit FastAPI directly, causing 400/404.
      {
        source: '/static/:path*',
        destination: 'http://127.0.0.1:8000/static/:path*', // Proxy to backend static files
      },
    ];
  },
  experimental: {
    turbo: {
      resolveAlias: {
        'canvas': require.resolve('./src/shims/canvas.js'),
      },
    },
  },
};

export default nextConfig;
