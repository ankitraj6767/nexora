import Link from 'next/link';
import type { Metadata } from 'next';
import { OnboardingShell } from '../OnboardingShell';

export const metadata: Metadata = { title: 'All set' };

export default function OnboardingDone() {
  return (
    <OnboardingShell
      step="done"
      skip={false}
      title="You’re all set"
      description="Your account is ready to go."
    >
      <div className="nx-card space-y-16 p-24">
        <p className="text-sm text-text">
          You can fine-tune who sees your posts and how you’re contacted any time in Settings —
          Nexora starts you on privacy-first defaults.
        </p>
        <div className="flex flex-wrap items-center gap-8">
          <Link href="/feed" className="nx-btn-primary">
            Go to your feed
          </Link>
          <Link href="/settings/privacy" className="nx-btn-secondary">
            Review privacy settings
          </Link>
        </div>
      </div>
    </OnboardingShell>
  );
}
