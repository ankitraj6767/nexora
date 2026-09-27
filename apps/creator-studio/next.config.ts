import path from 'node:path';
import type { NextConfig } from 'next';

/**
 * Creator Studio.
 *
 * The security headers mirror `apps/web` and `apps/admin` deliberately: a header that only exists on
 * one surface is one nobody tests, and this console makes the same kind of authenticated calls the
 * others do. Set here rather than in a proxy so they apply in development too.
 *
 * No CSP yet, for the same reason the other apps hold off: a `script-src` worth having needs
 * per-request nonces threaded through the App Router, and a permissive one with `unsafe-inline`
 * reports as "CSP enabled" while blocking nothing.
 */
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Container images (infrastructure/docker/Dockerfile.next) ship `.next/standalone`: server.js plus
  // only the traced node_modules, no dev dependencies. Ignored by `next dev`. The tracing root is the
  // monorepo root so workspace packages (@nexora/design-tokens, @nexora/contracts) are traced too.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),

  // Transpiled from source so a token change is picked up without a separate rebuild step.
  transpilePackages: ['@nexora/design-tokens'],

  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },

  eslint: {
    // Matches the sibling apps: `next build` fails hard without a config it can find, and the flat
    // config lives in `eslint.config.mjs` which `next lint` does not consume. Linting runs as its
    // own step.
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
