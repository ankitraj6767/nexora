import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { OwnListPage } from '../OwnListPage';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.restricted') };
}

/**
 * The accounts you have restricted.
 *
 * The only place a restriction can be seen at all: it is invisible to its target and no other read reports it,
 * so without this screen lifting one would depend on remembering who it was on.
 */
export default function RestrictedAccountsPage() {
  return <OwnListPage kind="restricted" />;
}
