import path from 'node:path';
import type { NextConfig } from 'next';

/**
 * Security headers are set here rather than in a proxy so they apply in development too. A header
 * that only exists in production is a header nobody tests, and the first time anyone finds out it
 * is wrong is after a deploy.
 *
 * No CSP yet, deliberately. A `script-src` strict enough to be worth having needs per-request
 * nonces threaded through the App Router, and a permissive CSP with `unsafe-inline` is worse than
 * none: it reports as "CSP enabled" in a review while blocking nothing. Tracked in TODO.md.
 */
const securityHeaders = [
  // The API is same-origin through the BFF, so a page never needs to be framed.
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Send the origin cross-site, the full path same-origin. Full URLs leak post ids and handles
  // into third-party referer logs.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Nothing here uses these, and denying by default means a future dependency cannot quietly
  // start asking.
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

  // Transpiled from source rather than consumed as a build artefact, so a token change is picked
  // up by the dev server without a separate rebuild step.
  transpilePackages: ['@nexora/design-tokens'],

  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },

  eslint: {
    // There is no ESLint config in this repo yet, and `next build` fails hard when it cannot find
    // one. Skipping the step is honest; adding a config that extends nothing would be theatre.
    ignoreDuringBuilds: true,
  },
};

export default nextConfig;
