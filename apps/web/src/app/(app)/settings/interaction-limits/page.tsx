import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import type { InteractionLimitView } from '@/lib/types';
import { InteractionLimitsForm } from './InteractionLimitsForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.interactionLimits') };
}

/**
 * Limit interactions — `GET/PUT/DELETE /api/v1/users/me/interaction-limits`.
 *
 * For somebody being piled on right now: for 1–28 days, comments from the chosen audience are held for the
 * caller's review (they appear in each post's approval queue), and messages and mentions from them are
 * quietened. The people limited are not told, and their own view of a held comment reads as published —
 * which is why nothing on this screen promises otherwise.
 */
export default async function InteractionLimitsPage() {
  const t = await getT();
  let limits: InteractionLimitView | null = null;
  let error: string | null = null;

  try {
    limits = await api<InteractionLimitView>('/api/v1/users/me/interaction-limits');
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : t('settings.interactionLimitsPage.loadError');
  }

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.interactionLimits')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('settings.interactionLimitsPage.lead')}</p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/settings/interaction-limits" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {limits ? <InteractionLimitsForm initial={limits} /> : null}
    </div>
  );
}
