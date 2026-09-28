'use client';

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
  return (
    <InterestPicker
      topics={topics}
      chosen={chosen}
      max={max}
      saveLabel={t('interests.saveAndContinue')}
      onSaved={() => router.push(next)}
    />
  );
}
