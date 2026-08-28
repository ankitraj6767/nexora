import type { Metadata, Viewport } from 'next';
import { brand } from '@nexora/design-tokens';
import './globals.css';

/**
 * The product name comes from the token package, never a literal. Brief §2: one place to change
 * branding, so a rename does not leave residue in the least-visited screens.
 */
export const metadata: Metadata = {
  title: {
    default: brand.name,
    template: `%s ${brand.titleSeparator} ${brand.name}`,
  },
  description: brand.tagline,
  applicationName: brand.name,
  // Public profiles and posts are indexable; every authenticated surface sets `noindex` in its own
  // metadata. Defaulting to indexable and opting out per page is the wrong way round for a social
  // product, so the authenticated layout segment overrides this rather than relying on it.
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Zoom is not disabled. `maximum-scale=1` is a common default in mobile-first templates and it
  // breaks pinch-zoom for low-vision users, which is a WCAG 1.4.4 failure.
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F8F9FB' },
    { media: '(prefers-color-scheme: dark)', color: '#0E1118' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        {/*
          A skip link is the first focusable element on every page. Without it a keyboard user tabs
          through the whole navigation rail on every single navigation.
        */}
        <a href="#main" className="nx-skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
