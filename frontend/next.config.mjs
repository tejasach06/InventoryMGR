// Compose and the frontend image set INVENTORYMGR_API_URL. On the host,
// localhost reaches the backend without relying on a container DNS name.
const apiUrl = process.env.INVENTORYMGR_API_URL ?? 'http://127.0.0.1:8000';

// Per-request nonce-based Content-Security-Policy is set in src/proxy.ts.
// These static security headers apply to every route, including static assets and /api rewrites.
export const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  experimental: {
    proxyClientMaxBodySize: '2gb',
  },
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiUrl}/api/:path*` }];
  },
};

export default nextConfig;
