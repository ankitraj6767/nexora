/**
 * "Continue with Google / Apple", rendered only for the providers the API reports as configured. Plain links to
 * `/oauth/<provider>/start`, so they work without JavaScript.
 */
export function ProviderButtons({ google, apple }: { google: boolean; apple: boolean }) {
  if (!google && !apple) {
    return null;
  }
  return (
    <div className="mt-16 space-y-8">
      <p className="text-center text-xs uppercase tracking-wide text-text-subtle">or</p>
      {google ? (
        // A plain anchor, not <Link>: it is a navigation to a route handler that redirects off-site.
        <a href="/oauth/google/start" className="nx-btn-secondary w-full">
          Continue with Google
        </a>
      ) : null}
      {apple ? (
        <a href="/oauth/apple/start" className="nx-btn-secondary w-full">
          Continue with Apple
        </a>
      ) : null}
    </div>
  );
}
