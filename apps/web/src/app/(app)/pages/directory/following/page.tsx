import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { Page, PageView } from '@/lib/types';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIRECTORY_PATH = '/pages/directory/following';

type Card = Pick<PageView, 'id' | 'name' | 'category' | 'state' | 'viewerFollows'>;

function isCard(value: unknown): value is Card {
  if (typeof value !== 'object' || value === null) return false;
  const card = value as Partial<Card>;
  return (
    typeof card.id === 'string' &&
    UUID.test(card.id) &&
    typeof card.name === 'string' &&
    card.name.trim().length > 0 &&
    typeof card.category === 'string' &&
    (card.state === 'DRAFT' || card.state === 'PUBLISHED' || card.state === 'UNPUBLISHED') &&
    typeof card.viewerFollows === 'boolean'
  );
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('pages.followingDirectory.title') };
}

export default async function FollowingPages() {
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  if (viewer.kind === 'anonymous') redirect('/login');
  if (viewer.kind === 'expired') redirect('/session/expired');

  // Native picks a bounded recent set and always returns a terminal Page. Do not accept a URL
  // cursor or invent a continuation, even when some of the followed pages are now unpublished.
  let cards: Card[] | null = null;
  let retry = false;
  try {
    const result = await api<Page<unknown> | null>('/api/v1/pages/following?limit=50', {
      noRetry: true,
    });
    if (Array.isArray(result?.items) && result.nextCursor == null && result.items.every(isCard)) {
      cards = result.items.filter((card) => card.viewerFollows && card.state === 'PUBLISHED');
    }
  } catch (error) {
    retry =
      error instanceof TypeError ||
      (error instanceof ApiError && (error.status === 503 || error.status === 504));
  }

  return (
    <div className="space-y-16">
      <header>
        <Link href="/pages" prefetch={false} className="nx-btn-secondary">
          {t('pages.followingDirectory.discover')}
        </Link>
        <h1 className="mt-12 text-xl">{t('pages.followingDirectory.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('pages.followingDirectory.lead')}</p>
      </header>

      {cards === null ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p>{t('pages.followingDirectory.unavailable')}</p>
          {retry ? (
            // A same-address document navigation guarantees a fresh authenticated GET.
            <a href={DIRECTORY_PATH} className="nx-btn-secondary mt-12">
              {t('common.retry')}
            </a>
          ) : null}
        </div>
      ) : cards.length === 0 ? (
        <p className="nx-card p-24 text-center">{t('pages.followingDirectory.empty')}</p>
      ) : (
        <ul className="grid gap-12 sm:grid-cols-2">
          {cards.map((card) => (
            <li key={card.id}>
              <Link
                href={`/pages/${card.id}`}
                prefetch={false}
                className="nx-card nx-focusable block p-16"
              >
                <p className="font-semibold text-text">{card.name}</p>
                <p className="text-sm text-text-muted">{card.category}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
