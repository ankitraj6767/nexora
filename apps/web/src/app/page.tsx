import Link from 'next/link';
import { redirect } from 'next/navigation';
import { brand } from '@nexora/design-tokens';
import { hasSession } from '@/lib/session';

/**
 * The landing page, for signed-out visitors only.
 *
 * Kept as a Server Component with no client JavaScript at all. Brief §84 warns against shipping the
 * full application bundle to an unauthenticated landing page, and the cheapest way to honour that is
 * for this route to contain nothing that needs hydrating.
 *
 * Deliberately plain. There is no product screenshot because there is no media pipeline to serve
 * one, and a stock illustration would be describing a product that does not look like that yet.
 */
export default async function LandingPage() {
  if (await hasSession()) {
    redirect('/feed');
  }

  return (
    // tabIndex={-1}: a <main> is not focusable by default, so the skip link would scroll without
    // moving focus. See the note in (auth)/layout.tsx.
    <main
      id="main"
      tabIndex={-1}
      className="mx-auto flex min-h-screen max-w-content flex-col px-16"
    >
      <header className="flex h-header items-center justify-between">
        <span className="text-lg font-bold text-text">{brand.name}</span>
        <Link href="/login" className="nx-btn-ghost px-12">
          Sign in
        </Link>
      </header>

      <div className="flex flex-1 flex-col justify-center py-64">
        <h1 className="max-w-prose text-4xl font-bold text-text">
          People, communities and conversations.
        </h1>
        <p className="mt-16 max-w-prose text-lg text-text-muted">
          {brand.name} is a social network where the privacy controls come first. Choose who sees
          each post, and change your mind later.
        </p>

        <div className="mt-32 flex flex-wrap gap-12">
          <Link href="/register" className="nx-btn-primary px-24">
            Create an account
          </Link>
          <Link href="/login" className="nx-btn-secondary px-24">
            Sign in
          </Link>
        </div>

        {/*
          An early-development notice rather than marketing claims. Every bullet below is something
          that actually works end to end; nothing aspirational is listed.
        */}
        <section className="mt-64 max-w-prose" aria-labelledby="status-heading">
          <h2 id="status-heading" className="text-sm font-semibold text-text">
            Early development
          </h2>
          <p className="mt-8 text-sm text-text-muted">
            This is a work in progress. What works today: accounts with email verification, posts
            with six audience levels, reactions, comments, friends and follows, a ranked home feed,
            and notifications. Not built yet: photos and video, messaging, search, communities.
          </p>
        </section>
      </div>

      <footer className="border-t border-border py-24 text-sm text-text-muted">
        {/*
          Legal links appear only once the documents exist. brand.legal.published gates them, so
          there is no link to a 404 — which is what §69 means at the level of a footer.
        */}
        {brand.legal.published ? (
          <nav aria-label="Legal" className="flex gap-16">
            <Link href={brand.legal.termsPath} className="hover:underline">
              Terms
            </Link>
            <Link href={brand.legal.privacyPath} className="hover:underline">
              Privacy
            </Link>
          </nav>
        ) : (
          <p>Terms and privacy policy are not published yet.</p>
        )}
      </footer>
    </main>
  );
}
