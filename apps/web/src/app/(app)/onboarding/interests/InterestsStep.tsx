'use client';

import { useState } from 'react';
import { recordGuideStep } from '../onboarding-actions';
import { useRouter } from 'next/navigation';
import type { InterestTopic } from '@/lib/types';
import { useT } from '@/i18n/client';
import { InterestPicker } from '../../InterestPicker';

/** The picker, moving on to the next onboarding step once the server has saved the choice. */
export function InterestsStep({
  topics,
  chosen,
  max,
  next,
}: {
  topics: InterestTopic[];
  chosen: string[];
  max: number;
  next: string;
}) {
  const t = useT();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <InterestPicker
        topics={topics}
        chosen={chosen}
        max={max}
        saveLabel={t('interests.saveAndContinue')}
        onSaved={async () => {
          const result = await recordGuideStep('interests', false);
          if (result.ok) router.push(next);
          else setError(result.error);
        }}
      />
    </>
  );
}
