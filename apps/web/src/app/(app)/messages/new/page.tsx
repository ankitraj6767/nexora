import Link from 'next/link';
import type { Metadata } from 'next';
import { api } from '@/lib/api';
import type { ProfileView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { ConversationSearch } from './ConversationSearch';
import { searchMessagePeople } from './people-search-actions';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await getT())('messages.newMessage'),
    // The query is in the URL. Same rule as /search: a crawled URL would publish what somebody typed.
    robots: { index: false, follow: false },
  };
}

/**
 * Starting a conversation.
 *
 * <h2>Why this is a search rather than a contact list</h2>
 * There is no "who can I message" endpoint, and building one from the friends list would be wrong in
 * both directions: it would exclude people you are allowed to message but are not friends with, and it
 * would include people whose `WHO_CAN_MESSAGE` setting will refuse you. The authority on whether a
 * message is permitted is the send itself, so this screen finds accounts and lets the server decide.
 *
 * That has a visible consequence worth being honest about: a person can appear here and still refuse a
 * message. The alternative — pre-filtering by asking about each candidate — would leak the setting to
 * anybody who could enumerate accounts, which is the thing the setting exists to prevent.
 *
 * <h2>People search is gated per candidate</h2>
 * `PROFILE_SEARCHABILITY` is applied to each result, and a block removes both directions. So this list
 * is already the set of accounts this viewer is allowed to discover — it is not a directory.
 */
export default async function NewMessagePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const { q } = await searchParams;
  const query = typeof q === 'string' ? q.trim() : '';
  const t = await getT();

  const me = await api<ProfileView>('/api/v1/users/me');
  const viewerId = me.userId ?? '';
  const initialOutcome = await searchMessagePeople(viewerId, query);

  return (
    <section aria-labelledby="new-message-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/messages" aria-label={t('messages.backToInbox')} className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-message-heading" className="text-xl font-bold text-text">
          {t('messages.newMessage')}
        </h1>
      </div>

      <ConversationSearch
        key={viewerId}
        viewerId={viewerId}
        initialQuery={query}
        initialOutcome={initialOutcome}
      />
    </section>
  );
}
