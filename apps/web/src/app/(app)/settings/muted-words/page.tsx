import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { readMutedKeywords } from '../safety-view';
import type { MutedKeywordView } from '@/lib/types';
import { MutedWordsManager } from './MutedWordsManager';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.mutedWords') };
}

/**
 * Muted words — `GET/POST/DELETE /api/v1/graph/muted-keywords`.
 *
 * A muted word collapses matching comments for the caller, stops matching notifications, and filters matching
 * posts out of feeds, depending on its scope. Matching is whole-word and case- and accent-insensitive, and
 * that is the server's to decide: this screen shows the stored (normalised) form rather than echoing what was
 * typed, so "Café" appears as the "cafe" it will actually match.
 *
 * The cap and the length limit are the server's too. They are stated in the copy and enforced by showing the
 * server's refusal, not by a second client-side rule that could drift from it.
 */
export default async function MutedWordsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId =
    viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
  const binding = typeof userId === 'string' ? await currentPasskeyBinding(userId) : null;
  let keywords: MutedKeywordView[] | null = null;
  let error: string | null = null;

  try {
    keywords = userId && binding ? await readMutedKeywords() : null;
    if (!keywords) error = t('settings.mutedWordsPage.loadError');
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('settings.mutedWordsPage.loadError');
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
        <h1 className="mt-4 text-xl">{t('settings.mutedWords')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('settings.mutedWordsPage.lead')}</p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/settings/muted-words" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {keywords && userId && binding ? (
        <MutedWordsManager
          key={userId + ':' + binding}
          initial={keywords}
          userId={userId}
          binding={binding}
        />
      ) : null}
    </div>
  );
}
