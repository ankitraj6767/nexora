import Link from 'next/link';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Not found',
  robots: { index: false, follow: false },
};

/**
 * One not-found screen for everything: a missing route, a deleted post, a profile the viewer may not see.
 *
 * Deliberately does not distinguish "does not exist" from "you may not see it" — the API returns 404 for
 * both so that a blocked or private account cannot be probed for, and this page keeps that property.
 */
export default function NotFound() {
  return (
    <div className="mx-auto max-w-md px-16 py-48">
      <div className="nx-card p-24">
        <h1 className="text-lg">Page not found</h1>
        <p className="mt-8 text-sm text-text-muted">
          The link may be broken, or what it points to may have been removed or made private.
        </p>
        <Link href="/feed" className="nx-btn-primary mt-16">
          Go to your feed
        </Link>
      </div>
    </div>
  );
}
