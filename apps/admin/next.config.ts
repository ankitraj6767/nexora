import path from 'node:path';
import type { NextConfig } from 'next';

/**
 * Headers are stricter than the public app's, and the differences are deliberate.
 *
 * `Referrer-Policy: no-referrer` rather than `strict-origin-when-cross-origin`: every admin URL
 * contains an account id or a case id, and a referrer header leaks it to whatever a moderator clicks
 * through to. On the public app the origin is not sensitive; here the path is.
 *
 * `X-Robots-Tag: noindex, nofollow, noarchive` at the header level, not only in metadata. A staff
 * console must never appear in an index, and a header applies to responses a crawler reaches without
 * executing React — an error page, a redirect, an API route.
 */
const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Container images (infrastructure/docker/Dockerfile.next) ship `.next/standalone`: server.js plus
  // only the traced node_modules, no dev dependencies. Ignored by `next dev`. The tracing root is the
  // monorepo root so workspace packages (@nexora/design-tokens, @nexora/contracts) are traced too.
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  transpilePackages: ['@nexora/design-tokens'],
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  // No ESLint config exists in this repository; `next build` hard-fails without this. Matches
  // apps/web rather than introducing a second convention.
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
