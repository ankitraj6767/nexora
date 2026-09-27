import type { Metadata } from 'next';
import { apiOrForbidden } from '@/lib/api';
import { deadlineLabel, humanise, shortId, timestamp } from '@/lib/format';
import type { QueuedAppeal } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { AppealReview } from './AppealReview';

export const metadata: Metadata = { title: 'Appeals' };

/**
 * The appeals queue, and deciding one.
 *
 * <h2>Ordered by how long somebody has been waiting, not by severity</h2>
 * Unlike every case queue, and the server does this deliberately: an appeal is a person living with a
 * penalty they say is wrong, and the cost of waiting is the same whatever the original decision was
 * about. This screen preserves that order rather than re-sorting by anything that looks more urgent.
 *
 * <h2>Assign and decide are both wired, and each refuses on its own terms</h2>
 * `POST /appeals/{id}/assign` needs `appeals:appeal:assign` (`SENIOR_MODERATOR` and above) and
 * `POST /appeals/{id}/decision` needs `appeals:appeal:decide` (`MODERATOR` and above, with
 * `appeals:appeal:decide:severe` for a severe original). The earlier worry — that a `MODERATOR` could
 * decide an appeal it could not see — is answered by the server itself: listing needs
 * `appeals:appeal:read:any`, which `MODERATOR` does not hold, so a moderator is refused the whole queue
 * here and never reaches a decision form it cannot use.
 *
 * The server refuses the original decider and the appellant on both routes, checked twice in the service
 * and once by a database constraint; that refusal is shown verbatim.
 *
 * <h2>What the reviewer cannot see from here</h2>
 * The original decision's action and cited rule. The queue row carries only its id, and there is no
 * `GET /moderation/decisions/{id}`. That is named on the page, because deciding an appeal without reading
 * what was decided is exactly the rubber-stamp an appeal exists to prevent.
 */
export default async function AppealsPage() {
  const appeals = await apiOrForbidden<QueuedAppeal[]>('/api/v1/moderation/appeals?limit=50');

  return (
    <>
      <h1 className="mb-16 text-xl">Appeals</h1>

      <Panel
        title="Waiting"
        description="Longest-waiting first. Not ordered by the severity of the original decision."
      >
        {appeals === null ? (
          <NoAccess permission="appeals:appeal:read:any" />
        ) : appeals.length === 0 ? (
          <Empty hint="An appeal only exists once somebody contests a decision about their own account.">
            No appeals are waiting.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {appeals.map((appeal) => {
              const deadline = deadlineLabel(appeal.slaDeadline);
              return (
                <li key={appeal.appealId} className="px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <span className="font-medium text-text" title={appeal.appealId}>
                      Appeal <span className="nx-num">{shortId(appeal.appealId)}</span>
                    </span>
                    <span className="text-text-muted" title={appeal.decisionId}>
                      against decision <span className="nx-num">{shortId(appeal.decisionId)}</span>
                    </span>
                    <span className="nx-pill-neutral">{humanise(appeal.status)}</span>
                    <span className={deadline.overdue ? 'nx-pill-danger' : 'nx-pill-neutral'}>
                      {deadline.label}
                    </span>
                    <time className="ml-auto text-xs text-text-subtle" dateTime={appeal.createdAt}>
                      filed {timestamp(appeal.createdAt)}
                    </time>
                  </div>
                  <div className="mt-8">
                    {appeal.structuredReason ? (
                      <span className="nx-pill-neutral">{humanise(appeal.structuredReason)}</span>
                    ) : null}
                    {appeal.statement ? (
                      <p className="mt-4 whitespace-pre-wrap text-text-muted">{appeal.statement}</p>
                    ) : (
                      <p className="mt-4 text-text-subtle">
                        No statement — somebody who simply disagrees does not have to compose an
                        argument to be heard.
                      </p>
                    )}
                  </div>
                  <details className="mt-12 rounded-md border border-border px-12 py-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm font-medium text-accent-text">
                      Review this appeal
                    </summary>
                    <div className="mt-12">
                      <AppealReview appealId={appeal.appealId} status={appeal.status} />
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Before deciding" description="What this screen cannot show you.">
        <Empty hint="The queue row carries the decision id only, and there is no endpoint that reads a decision by id. Search the audit trail for moderation.decision.created on the subject to see the action and the rule cited.">
          The original decision&rsquo;s action and cited rule are not available here yet.
        </Empty>
      </Panel>
    </>
  );
}
