export type PollSummary = {
  question?: string;
  multipleChoice: boolean;
  closesAt: string;
  closed: boolean;
  totalVotes: number;
  resultsVisible: boolean;
  options: { label: string; count?: number }[];
};
export type PollRead = { status: 'ready'; summary: PollSummary } | { status: 'unavailable' };
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
const timestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?Z$/.exec(value);
  const t = Date.parse(value);
  return Boolean(
    match && Number.isFinite(t) && new Date(t).toISOString().slice(0, 19) === match[1],
  );
};
/** Native already-authorized PostView only. Never copy option IDs, voter selections or withheld counts. */
export function readPollSummary(raw: unknown): PollRead | undefined {
  const post = object(raw);
  if (!post || (post.kind !== 'POLL' && post.poll == null)) return undefined;
  const unavailable: PollRead = { status: 'unavailable' };
  const p = object(post.poll);
  if (
    post.kind !== 'POLL' ||
    !p ||
    !uuid(p.id) ||
    (p.question != null &&
      (typeof p.question !== 'string' || !p.question.trim() || p.question.length > 300)) ||
    typeof p.multipleChoice !== 'boolean' ||
    typeof p.closed !== 'boolean' ||
    typeof p.resultsVisible !== 'boolean' ||
    typeof p.canVote !== 'boolean' ||
    (p.closed && p.canVote) ||
    !timestamp(p.closesAt) ||
    !count(p.totalVotes) ||
    !Array.isArray(p.options) ||
    p.options.length < 2 ||
    p.options.length > 12 ||
    !Array.isArray(p.viewerOptionIds) ||
    p.viewerOptionIds.length > p.options.length ||
    (!p.multipleChoice && p.viewerOptionIds.length > 1) ||
    p.resultsVisible !== (p.closed || p.viewerOptionIds.length > 0)
  )
    return unavailable;
  const options: PollSummary['options'] = [];
  const ids = new Set<string>(),
    labels = new Set<string>();
  let total = 0;
  for (const item of p.options as unknown[]) {
    const r = object(item);
    if (
      !r ||
      !uuid(r.id) ||
      ids.has(r.id.toLowerCase()) ||
      typeof r.label !== 'string' ||
      !r.label.trim() ||
      r.label.length > 120 ||
      labels.has(r.label.trim().toLowerCase())
    )
      return unavailable;
    ids.add(r.id.toLowerCase());
    labels.add(r.label.trim().toLowerCase());
    if (p.resultsVisible) {
      if (!count(r.voteCount) || r.voteCount > p.totalVotes) return unavailable;
      total += r.voteCount;
      options.push({ label: r.label, count: r.voteCount });
    } else {
      if (r.voteCount != null) return unavailable;
      options.push({ label: r.label });
    }
  }
  const selections = new Set<string>();
  for (const id of p.viewerOptionIds as unknown[]) {
    if (!uuid(id) || !ids.has(id.toLowerCase()) || selections.has(id.toLowerCase()))
      return unavailable;
    selections.add(id.toLowerCase());
  }
  if (
    (selections.size > 0 && p.totalVotes === 0) ||
    (p.resultsVisible && (total < p.totalVotes || (!p.multipleChoice && total !== p.totalVotes)))
  )
    return unavailable;
  return {
    status: 'ready',
    summary: {
      ...(typeof p.question === 'string' ? { question: p.question } : {}),
      multipleChoice: p.multipleChoice,
      closesAt: p.closesAt,
      closed: p.closed,
      totalVotes: p.totalVotes,
      resultsVisible: p.resultsVisible,
      options,
    },
  };
}
