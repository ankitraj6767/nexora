import { brand } from '@nexora/design-tokens';

/**
 * The shell for pages a signed-in account reaches before it is staff.
 *
 * Outside `(console)` on purpose. The console shell renders its factor-required screen *instead of* its
 * children for any account whose staff role lacks the factor it needs — and an invitee may well hold such
 * a role already (a moderator with no factor, invited to something else), or be exactly the account the
 * invitation is about to make staff. Acceptance must stay reachable in both cases, so it has its own shell:
 * centred, one column, no console navigation it could not use yet.
 */
export default function InvitationLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-16 py-24">
      {/* tabIndex={-1}: a <main> is not focusable, so the skip link would scroll without moving focus. */}
      <main id="main" tabIndex={-1} className="w-full max-w-lg">
        <p className="mb-24 text-center text-sm font-semibold uppercase tracking-wide text-text-muted">
          {brand.name} Console
        </p>
        <div className="nx-card p-24">{children}</div>
      </main>
    </div>
  );
}
