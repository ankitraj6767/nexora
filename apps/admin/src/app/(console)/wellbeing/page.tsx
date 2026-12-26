import type { Metadata } from 'next';
import Link from 'next/link';
import { Panel, NoAccess, ErrorState } from '../Panel';
import { readWellbeing } from './read';
import { PreferenceControls } from './PreferenceControls';
export const metadata: Metadata = {
  title: 'My wellbeing',
  robots: { index: false, follow: false },
};
export default async function WellbeingPage() {
  const state = await readWellbeing();
  return (
    <>
      <h1 className="mb-16 text-xl">My wellbeing</h1>
      <Panel
        title="My category opt-outs"
        description="Personal review preferences. No justification or manager approval is required."
      >
        {state.status === 'ready' ? (
          <PreferenceControls actorId={state.actorId} initial={state.preferences} />
        ) : state.status === 'denied' ? (
          <NoAccess permission="moderation:wellbeing:optout:own" />
        ) : (
          <ErrorState message="Your own wellbeing preferences could not be confirmed. Refresh before changing them." />
        )}
      </Panel>
      <Panel title="What opting out does">
        <div className="space-y-8 p-16 text-sm text-text-muted">
          <p>
            Opt-outs keep the chosen categories out of new claims and your current claim list. They
            are personal preferences, not performance signals. New opt-outs here are indefinite;
            existing time-limited preferences keep their recorded expiry.
          </p>
          <p>
            If you already have a matching case open, you can release it without a reason. Opting
            out does not close the case or change its enforcement decision.
          </p>
          <Link href="/queues" className="nx-btn-secondary">
            Back to my queues
          </Link>
        </div>
      </Panel>
    </>
  );
}
