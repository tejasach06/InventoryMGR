// Compose and the frontend image set INVENTORYMGR_API_URL. On the host,
// localhost reaches the backend without relying on a container DNS name.
const apiUrl = process.env.INVENTORYMGR_API_URL ?? 'http://127.0.0.1:8000';

// Follow-up: a nonce-based script-src/style-src CSP (needs a proxy that mints a nonce per request, since
// Next's inline bootstrap scripts break under a static script-src). These cover framing, base, forms, plugins.
export const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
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
