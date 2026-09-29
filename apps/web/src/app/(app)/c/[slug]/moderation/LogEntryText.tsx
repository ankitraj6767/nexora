import Link from 'next/link';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import type { CommunityLogEntryView, ProfileSummary } from '@/lib/types';

/**
 * One moderation-log row as a sentence: "{actor} pinned {target}".
 *
 * <h2>Templates, not concatenation</h2>
 * Each known action has a whole-sentence template with `{actor}` and optionally `{target}` placeholders, because
 * word order differs between languages — Hindi puts the verb last ("{actor} ने {target} पिन की") — and gluing
 * "actor + verb + target" together would only ever read right in English. The placeholders are split out and
 * rendered as elements so names stay bold and a post target stays a link.
 *
 * <h2>Unknown actions are shown raw, never guessed</h2>
 * The server's action enum is open and grows (POST_PINNED and POST_UNPINNED arrived with V1063). An action
 * without a template here is rendered as its lower-cased name after the actor rather than falling through to a
 * vague "did something", so a new action type is still visible to the moderators who most need to see it.
 */
const TEMPLATES: Record<string, MessageKey> = {
  MEMBER_REMOVED: 'communityModeration.log.actions.MEMBER_REMOVED',
  MEMBER_BANNED: 'communityModeration.log.actions.MEMBER_BANNED',
  MEMBER_UNBANNED: 'communityModeration.log.actions.MEMBER_UNBANNED',
  ROLE_ASSIGNED: 'communityModeration.log.actions.ROLE_ASSIGNED',
  JOIN_REQUEST_APPROVED: 'communityModeration.log.actions.JOIN_REQUEST_APPROVED',
  JOIN_REQUEST_DENIED: 'communityModeration.log.actions.JOIN_REQUEST_DENIED',
  RULE_ADDED: 'communityModeration.log.actions.RULE_ADDED',
  RULE_UPDATED: 'communityModeration.log.actions.RULE_UPDATED',
  RULE_REMOVED: 'communityModeration.log.actions.RULE_REMOVED',
  ANNOUNCEMENT_POSTED: 'communityModeration.log.actions.ANNOUNCEMENT_POSTED',
  ANNOUNCEMENT_REMOVED: 'communityModeration.log.actions.ANNOUNCEMENT_REMOVED',
  SETTINGS_UPDATED: 'communityModeration.log.actions.SETTINGS_UPDATED',
  OWNERSHIP_TRANSFERRED: 'communityModeration.log.actions.OWNERSHIP_TRANSFERRED',
  POST_PINNED: 'communityModeration.log.actions.POST_PINNED',
  POST_UNPINNED: 'communityModeration.log.actions.POST_UNPINNED',
  POST_REMOVED: 'communityModeration.log.actions.POST_REMOVED',
};

function nameOf(summary: ProfileSummary | undefined, someone: string): string {
  return summary?.displayName ?? (summary?.handle ? `@${summary.handle}` : someone);
}

export async function LogEntryText({
  entry,
  people,
}: {
  entry: CommunityLogEntryView;
  people: Map<string, ProfileSummary>;
}) {
  const t = await getT();
  const someone = t('common.someone');
  const actor = <span className="font-semibold">{nameOf(people.get(entry.actorId), someone)}</span>;
  // A POST target is a post id, not a person: it becomes a link to the post (which 404s honestly if the post
  // has since been deleted). A MEMBER target is a person, hydrated with everything else on the page.
  const target =
    entry.targetType === 'POST' && entry.targetId ? (
      <Link
        href={`/p/${entry.targetId}`}
        className="nx-focusable rounded-sm font-semibold underline"
      >
        {t('communityModeration.log.aPost')}
      </Link>
    ) : (
      <span className="font-semibold">
        {nameOf(entry.targetId ? people.get(entry.targetId) : undefined, someone)}
      </span>
    );
  const key = TEMPLATES[entry.action];
  if (!key) {
    return (
      <>
        {actor}{' '}
        <span className="text-text-muted">{entry.action.toLowerCase().replace(/_/g, ' ')}</span>
      </>
    );
  }
  // No values are passed, so the placeholders survive interpolation and can be split out here.
  const parts = t(key).split(/(\{actor\}|\{target\})/);
  return (
    <>
      {parts.map((part, index) =>
        part === '{actor}' ? (
          <span key={index}>{actor}</span>
        ) : part === '{target}' ? (
          <span key={index}>{target}</span>
        ) : (
          <span key={index} className="text-text-muted">
            {part}
          </span>
        ),
      )}
    </>
  );
}
