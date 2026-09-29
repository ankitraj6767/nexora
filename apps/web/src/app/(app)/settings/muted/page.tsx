import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { OwnListPage } from '../OwnListPage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.muted') };
}

/**
 * The accounts you have muted, with where each mute applies and when it lapses.
 *
 * Muted words live on `/settings/muted-words`; this is accounts only. A lapsed timed mute is not listed — the
 * server filters it at the instant it stops applying.
 */
export default function MutedAccountsPage() {
  return <OwnListPage kind="muted" />;
}
