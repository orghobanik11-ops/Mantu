import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // This module is provided by the Cloudflare Workers runtime, not Node.js.
  // Keep the compatibility-only Next.js build from trying to bundle it.
  serverExternalPackages: ["cloudflare:workers"],
};

export default nextConfig;
