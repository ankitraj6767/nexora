import Link from 'next/link';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { OnboardingShell } from './OnboardingShell';

export const metadata: Metadata = { title: 'Welcome' };

export default function OnboardingWelcome() {
  return (
    <OnboardingShell
      step="welcome"
      skip={false}
      title={`Welcome to ${brand.name}`}
      description="A few quick steps to get your account set up. You can skip anything and change it later."
    >
      <div className="nx-card space-y-16 p-24">
        <ul className="space-y-8 text-sm text-text">
          <li>• Add a short bio so people know who you are.</li>
          <li>• Add a photo, follow a few accounts and join a community to fill your feed.</li>
          <li>• Choose a privacy starting point and what you want to hear about.</li>
          <li>• Everything here is optional and editable in Settings.</li>
        </ul>
        <div className="flex items-center gap-8">
          <Link href="/onboarding/profile" className="nx-btn-primary">
            Get started
          </Link>
          <Link href="/feed" className="nx-btn-ghost px-12">
            Skip for now
          </Link>
        </div>
      </div>
    </OnboardingShell>
  );
}
