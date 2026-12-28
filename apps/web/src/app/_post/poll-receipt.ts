import type { PollView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const validId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;

export function validBallot(ids: unknown, allowEmpty: boolean): ids is string[] {
  return (
    Array.isArray(ids) &&
    ids.length <= 12 &&
    (allowEmpty || ids.length > 0) &&
    ids.every(validId) &&
    new Set(ids).size === ids.length
  );
}

export function ballotKey(poll: PollView) {
  return JSON.stringify([...(poll.viewerOptionIds ?? [])].sort());
}

/** The native receipt is a full viewer-specific poll, not an optimistic count. */
export function exactPoll(
  value: unknown,
  pollId: string,
  desired?: readonly string[],
): PollView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as PollView;
  if (
    !validId(pollId) ||
    p.id !== pollId ||
    (p.question != null && typeof p.question !== 'string') ||
    typeof p.multipleChoice !== 'boolean' ||
    typeof p.closed !== 'boolean' ||
    typeof p.canVote !== 'boolean' ||
    (p.closed && p.canVote) ||
    typeof p.resultsVisible !== 'boolean' ||
    !count(p.totalVotes) ||
    typeof p.closesAt !== 'string' ||
    !Number.isFinite(Date.parse(p.closesAt)) ||
    !Array.isArray(p.options) ||
    p.options.length < 2 ||
    p.options.length > 12 ||
    !validBallot(p.viewerOptionIds, true) ||
    (!p.multipleChoice && p.viewerOptionIds.length > 1) ||
    p.resultsVisible !== (p.closed || p.viewerOptionIds.length > 0)
  )
    return null;
  const selected = p.viewerOptionIds;
  const ids = new Set<string>();
  for (const option of p.options) {
    if (
      !option ||
      !validId(option.id) ||
      ids.has(option.id) ||
      typeof option.label !== 'string' ||
      !option.label.trim() ||
      (p.resultsVisible
        ? !count(option.voteCount) || option.voteCount > p.totalVotes
        : option.voteCount != null)
    )
      return null;
    ids.add(option.id);
  }
  if (
    p.viewerOptionIds.some((id) => !ids.has(id)) ||
    (p.viewerOptionIds.length > 0 &&
      (p.totalVotes < 1 ||
        p.options.some((o) => selected.includes(o.id) && (o.voteCount ?? 0) < 1)))
  )
    return null;
  if (
    desired !== undefined &&
    (!validBallot(desired, true) ||
      desired.length !== p.viewerOptionIds.length ||
      desired.some((id) => !selected.includes(id)))
  )
    return null;
  return p;
}

/** Options/definition are immutable; a fresh closure or distinct own ballot supersedes a receipt. */
export function pollDefinition(poll: PollView) {
  return JSON.stringify([
    poll.id,
    poll.question ?? null,
    poll.multipleChoice,
    poll.closesAt,
    poll.options.map(({ id, label }) => [id, label]),
  ]);
}

export function pollSourceMatchesBaseline(source: PollView, baseline: PollView) {
  return (
    pollDefinition(source) === pollDefinition(baseline) &&
    source.closed === baseline.closed &&
    source.canVote === baseline.canVote &&
    ballotKey(source) === ballotKey(baseline)
  );
}
