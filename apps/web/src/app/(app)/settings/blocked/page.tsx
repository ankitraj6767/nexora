import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { BlockedView, ProfileSummary } from '@/lib/types';
import { PersonRow } from '../../PersonRow';
import { UnblockButton } from './UnblockButton';

export const metadata: Metadata = { title: 'Blocked accounts' };

/**
 * The accounts you have blocked.
 *
 * <h2>Why this screen has to exist</h2>
 * Blocking is bidirectional and the gate does not care which side is asking, so a blocked account's
 * profile returns 404 to the blocker too. Without this list there is no surface anywhere that can name
 * the people you have blocked, and no way to undo one short of remembering a raw UUID — blocking would be
 * a door that only opens one way. The API endpoint was added for exactly this reason.
 *
 * <h2>The names may not resolve, and that is expected</h2>
 * `GET /graph/blocks` returns ids and timestamps only, and `GET /users/summaries` runs the profile gate —
 * which refuses a blocked pair. So hydration will frequently return nothing for these ids, and rows
 * render as unavailable while still offering unblock.
 *
 * That is not a bug to route around: it is the block working. The unblock control is keyed by the id from
 * the block list rather than by anything hydration returned, so it works regardless of whether a name
 * could be shown. Making the row's *button* independent of the row's *label* is the detail that keeps this
 * screen functional.
 */
export default async function BlockedPage() {
  let blocks: BlockedView[] | null = null;
  let error: string | null = null;

  try {
    blocks = await api<BlockedView[]>('/api/v1/graph/blocks?limit=100');
  } catch (caught) {
    error =
      caught instanceof ApiError ? caught.message : 'We could not load your blocked accounts.';
  }

  // Attempted anyway. Some blocked accounts may still resolve depending on how the gate orders its
  // checks, and a name is better than "Not available" whenever one is available.
  // Typed explicitly. A bare `new Map()` infers `Map<any, any>`, which made every `people.get(...)`
  // below an `any` and silently switched off type checking on the row props — the exact hole brief §78
  // forbids, found by the linter the first time it ran.
  const people: Map<string, ProfileSummary> = blocks
    ? await hydratePeople(blocks.map((block) => block.userId))
    : new Map<string, ProfileSummary>();

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Blocked accounts</h1>
        <p className="mt-4 text-sm text-text-muted">
          Blocked accounts cannot see your profile or posts, message you, or interact with you — and
          you will not see them either.
        </p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/settings/blocked" className="nx-btn-secondary mt-16">
            Try again
          </Link>
        </div>
      ) : null}

      {blocks && blocks.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">You have not blocked anyone</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            You can block someone from their profile at any time. It takes effect immediately and
            does not notify them.
          </p>
        </div>
      ) : null}

      {blocks && blocks.length > 0 ? (
        <>
          <ul className="nx-card divide-y divide-border">
            {blocks.map((block) => (
              <li key={block.userId}>
                <PersonRow
                  summary={people.get(block.userId)}
                  since={block.since}
                  sinceLabel="blocked"
                  // Keyed by the id from the block list, not by anything hydration returned — so unblock
                  // works even when the name could not be shown, which is the common case here.
                  action={
                    <UnblockButton
                      targetId={block.userId}
                      handle={people.get(block.userId)?.handle}
                    />
                  }
                />
              </li>
            ))}
          </ul>

          <p className="text-xs text-text-subtle">
            Unblocking does not restore anything that was removed when you blocked them — follows in
            either direction stay gone, and you would each need to follow again.
          </p>
        </>
      ) : null}
    </div>
  );
}
