import type { Metadata } from 'next';
import { apiOrForbidden } from '@/lib/api';
import { deadlineLabel, humanise, shortId, timestamp } from '@/lib/format';
import type { QueuedAppeal } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';

export const metadata: Metadata = { title: 'Appeals' };

/**
 * The appeals queue.
 *
 * <h2>Ordered by how long somebody has been waiting, not by severity</h2>
 * Unlike every case queue, and the server does this deliberately: an appeal is a person living with a
 * penalty they say is wrong, and the cost of waiting is the same whatever the original decision was
 * about. This screen preserves that order rather than re-sorting by anything that looks more urgent.
 *
 * <h2>Deciding is not offered here yet, and it is named rather than implied</h2>
 * `POST /moderation/appeals/{id}/decision` exists and enforces the control that matters — the original
 * decider cannot decide the appeal, checked twice in the service and once by a database constraint. What
 * is missing is the assignment step: `appeals:appeal:assign` is held by `SENIOR_MODERATOR`, while
 * `appeals:appeal:decide` is held by `MODERATOR`, so a `MODERATOR` can decide an appeal it cannot list or
 * assign. Wiring a decision form without assignment would produce a screen where the person who can see
 * the queue cannot act and the person who can act cannot see it.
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
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Appeal</th>
                <th scope="col">Against</th>
                <th scope="col">Status</th>
                <th scope="col">Reason given</th>
                <th scope="col">SLA</th>
                <th scope="col">Filed</th>
              </tr>
            </thead>
            <tbody>
              {appeals.map((appeal) => {
                const deadline = deadlineLabel(appeal.slaDeadline);
                return (
                  <tr key={appeal.appealId}>
                    <td title={appeal.appealId} className="nx-num">
                      {shortId(appeal.appealId)}
                    </td>
                    <td title={appeal.decisionId} className="nx-num">
                      {shortId(appeal.decisionId)}
                    </td>
                    <td>{humanise(appeal.status)}</td>
                    <td className="max-w-sm">
                      {appeal.structuredReason ? (
                        <span className="nx-pill-neutral">{humanise(appeal.structuredReason)}</span>
                      ) : null}
                      {appeal.statement ? (
                        <p className="mt-4 whitespace-pre-wrap text-text-muted">
                          {appeal.statement}
                        </p>
                      ) : (
                        <p className="text-text-subtle">
                          No statement — somebody who simply disagrees does not have to compose an
                          argument to be heard.
                        </p>
                      )}
                    </td>
                    <td className={deadline.overdue ? 'text-danger' : undefined}>
                      {deadline.label}
                    </td>
                    <td>{timestamp(appeal.createdAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Deciding an appeal" description="Not available from the console yet.">
        <Empty hint="The endpoints exist and enforce that the original decider cannot decide the appeal. What is missing is assignment: appeals:appeal:assign is SENIOR_MODERATOR and appeals:appeal:decide is MODERATOR, so today one role can see the queue and another can act on it.">
          A decision form is deliberately not shown here.
        </Empty>
      </Panel>
    </>
  );
}
