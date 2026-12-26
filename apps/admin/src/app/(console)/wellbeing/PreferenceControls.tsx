'use client';
import { useRef, useState } from 'react';
import { timestamp } from '@/lib/format';
import { ConfirmButton } from '../Confirm';
import {
  CATEGORY_LABELS,
  WELLBEING_CATEGORIES,
  type Preference,
  type Category,
} from './preferences';
import { optInCategory, optOutCategory, type WellbeingResult } from './actions';
export function PreferenceControls({
  actorId,
  initial,
}: {
  actorId: string;
  initial: Preference[];
}) {
  const [preferences, setPreferences] = useState(initial);
  const [outcome, setOutcome] = useState<WellbeingResult | null>(null);
  const [pending, setPending] = useState<Category | null>(null);
  const gate = useRef(false);
  async function change(category: Category, remove?: Preference) {
    if (gate.current || outcome?.status === 'unconfirmed' || outcome?.status === 'refused') return;
    gate.current = true;
    setPending(category);
    setOutcome(null);
    try {
      const receipt = remove
        ? await optInCategory(actorId, remove)
        : await optOutCategory(actorId, category);
      if (receipt.status === 'confirmed') setPreferences(receipt.preferences);
      setOutcome(receipt);
    } catch {
      setOutcome({
        status: 'unconfirmed',
        message:
          'Your change could not be confirmed. Refresh your preferences before making another change.',
      });
    } finally {
      gate.current = false;
      setPending(null);
    }
  }
  const blocked = outcome?.status === 'unconfirmed' || outcome?.status === 'refused';
  return (
    <div className="p-16 space-y-12">
      <ul className="divide-y divide-border rounded-md border border-border">
        {WELLBEING_CATEGORIES.map((category) => {
          const current = preferences.find((p) => p.category === category);
          const label = CATEGORY_LABELS[category];
          return (
            <li key={category} className="flex flex-wrap items-center justify-between gap-12 p-12">
              <div>
                <p className="font-medium text-text">{label}</p>
                <p className="text-sm text-text-muted">
                  {current ? (
                    current.expiresAt ? (
                      <>
                        Opted out until{' '}
                        <time dateTime={current.expiresAt}>{timestamp(current.expiresAt)}</time>
                      </>
                    ) : (
                      'Opted out indefinitely'
                    )
                  ) : (
                    'Not opted out'
                  )}
                </p>
              </div>
              {current ? (
                <ConfirmButton
                  label={`Remove ${label} opt-out`}
                  tone="secondary"
                  title={`Allow ${label} reviews again?`}
                  confirmLabel="Remove opt-out"
                  disabled={blocked || pending !== null}
                  onConfirm={() => change(category, current)}
                >
                  <p>
                    This removes your current opt-out. Cases in this category may appear in your
                    queue again.
                  </p>
                </ConfirmButton>
              ) : (
                <button
                  className="nx-btn-primary"
                  type="button"
                  disabled={blocked || pending !== null}
                  onClick={() => void change(category)}
                >
                  {pending === category ? 'Saving…' : `Opt out of ${label}`}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {outcome ? (
        <p
          role={outcome.status === 'confirmed' ? 'status' : 'alert'}
          className={
            outcome.status === 'confirmed' ? 'text-sm text-success' : 'text-sm text-danger'
          }
        >
          {outcome.message}
        </p>
      ) : null}
      {blocked ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          Refresh my preferences
        </button>
      ) : null}
    </div>
  );
}
