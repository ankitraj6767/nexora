import { brand } from '@nexora/design-tokens';

/** Centred, single-column, no navigation. There is nowhere to go before signing in. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-16 py-24">
      {/* tabIndex={-1}: a <main> is not focusable, so the skip link would scroll without moving focus. */}
      <main id="main" tabIndex={-1} className="w-full max-w-message">
        <p className="mb-24 text-center text-sm font-semibold uppercase tracking-wide text-text-muted">
          {brand.name} Studio
        </p>
        <div className="nx-card p-24">{children}</div>
      </main>
    </div>
  );
}
