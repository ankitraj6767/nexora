import type { Metadata, Viewport } from 'next';
import { brand } from '@nexora/design-tokens';
import './globals.css';

/**
 * The product name comes from the token package, never a literal (brief §2). The title is scoped to
 * the studio so a browser tab reads "Content · Nexora Studio".
 */
export const metadata: Metadata = {
  title: {
    default: `${brand.name} Studio`,
    template: `%s ${brand.titleSeparator} ${brand.name} Studio`,
  },
  description: 'Manage your presence, pages and audience on ' + brand.name + '.',
  applicationName: `${brand.name} Studio`,
  // Every surface here is behind a session. Nothing in the studio should ever be indexed.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F8F9FB' },
    { media: '(prefers-color-scheme: dark)', color: '#0E1118' },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <a href="#main" className="nx-skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
