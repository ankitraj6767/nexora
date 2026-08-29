import type { Metadata, Viewport } from 'next';
import { brand } from '@nexora/design-tokens';
import './globals.css';

/**
 * `noindex` at the root, not per-segment.
 *
 * The public app defaults to indexable because it has public profiles and opts out of the
 * authenticated segment. This console has nothing public, so the default is inverted: every route is
 * `noindex, nofollow`, and there is no segment that could opt back in. `next.config.ts` sets the same
 * thing as an HTTP header, which covers the responses React never renders — error pages, redirects.
 */
export const metadata: Metadata = {
  title: {
    default: `${brand.name} Console`,
    template: `%s · ${brand.name} Console`,
  },
  description: 'Internal trust, safety and operations console.',
  robots: { index: false, follow: false, nocache: true },
};

export const viewport: Viewport = {
  // The console is a desktop tool. It stays responsive and readable on a tablet, but it does not
  // pretend a moderation queue is a phone surface, and it does not lock zoom — WCAG 1.4.4.
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen bg-background font-sans text-base text-text antialiased">
        {/*
          The skip link. First tab stop, visually hidden until focused.

          `href="#main"` alone scrolls without moving focus, because a <main> is not focusable by
          default — every layout below therefore sets tabIndex={-1} on it. Without that the link
          appears to work for a sighted keyboard user and does nothing for a screen-reader user.
        */}
        <a
          href="#main"
          className="nx-focusable sr-only focus:not-sr-only focus:absolute focus:left-16 focus:top-16 focus:z-modal focus:rounded-md focus:bg-surface focus:px-16 focus:py-8 focus:text-text"
        >
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
