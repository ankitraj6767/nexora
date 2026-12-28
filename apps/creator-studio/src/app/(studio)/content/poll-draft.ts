import { samePersistedTransitionTime } from './persisted-transition-time';

export type PollDraft = {
  question: string;
  options: string[];
  multipleChoice: boolean;
  durationSeconds: number;
};
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const uuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export const newPollDraft = (): PollDraft => ({
  question: '',
  options: ['', ''],
  multipleChoice: false,
  durationSeconds: 86400,
});
export function pollOptionsLimit(raw: unknown): number {
  const value = object(raw)?.pollOptionsMax;
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 12
    ? value
    : 0;
}
export function checkedPollDraft(raw: unknown): PollDraft | null {
  const v = object(raw);
  if (
    !v ||
    typeof v.question !== 'string' ||
    v.question.length > 300 ||
    !Array.isArray(v.options) ||
    v.options.length < 2 ||
    v.options.length > 12 ||
    v.options.some((option: unknown) => typeof option !== 'string' || option.length > 120) ||
    typeof v.multipleChoice !== 'boolean' ||
    typeof v.durationSeconds !== 'number' ||
    !Number.isInteger(v.durationSeconds) ||
    v.durationSeconds < 300 ||
    v.durationSeconds > 604800
  )
    return null;
  return {
    question: v.question,
    options: v.options as string[],
    multipleChoice: v.multipleChoice,
    durationSeconds: v.durationSeconds,
  };
}
export function finalizedPoll(raw: unknown, limit: number): PollDraft | null {
  const draft = checkedPollDraft(raw);
  if (!draft || draft.options.length > limit || limit < 2) return null;
  const options = draft.options.map((option) => option.trim());
  if (
    options.some((option) => option === '') ||
    new Set(options.map((option) => option.toLowerCase())).size !== options.length
  )
    return null;
  return { ...draft, question: draft.question.trim(), options };
}
export function pollFormValue(
  data: FormData,
): { status: 'absent' } | { status: 'invalid' } | { status: 'ready'; poll: PollDraft } {
  const values = data.getAll('pollDraft');
  if (values.length === 0) return { status: 'absent' };
  const value = values[0];
  if (values.length !== 1 || typeof value !== 'string' || value.length > 5000)
    return { status: 'invalid' };
  try {
    const poll = finalizedPoll(JSON.parse(value), 12);
    return poll ? { status: 'ready', poll } : { status: 'invalid' };
  } catch {
    return { status: 'invalid' };
  }
}
const instant = (raw: unknown): { seconds: number; fraction: string } | null => {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!match) return null;
  const ms = Date.parse(match[1] + 'Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== match[1]) return null;
  return { seconds: ms / 1000, fraction: (match[2] ?? '').padEnd(9, '0') };
};
function exactDuration(
  created: NonNullable<ReturnType<typeof instant>>,
  closes: NonNullable<ReturnType<typeof instant>>,
  rawClose: unknown,
  duration: number,
): boolean {
  if (closes.seconds - created.seconds === duration && closes.fraction === created.fraction)
    return true;
  // Current post creation canonicalizes createdAt to PostgreSQL microseconds, while a managed
  // PollView may still carry the original nanosecond closing instant. This accepts precisely the
  // proven durable conversion, not an adjacent microsecond or a tolerance around either time.
  if (!created.fraction.endsWith('000') || typeof rawClose !== 'string') return false;
  const expected =
    new Date((created.seconds + duration) * 1000).toISOString().slice(0, 19) +
    '.' +
    created.fraction +
    'Z';
  return samePersistedTransitionTime(rawClose, expected);
}

export function exactPollReceipt(post: Record<string, unknown>, expected: PollDraft): boolean {
  const p = object(post.poll);
  const created = instant(post.createdAt),
    closes = instant(p?.closesAt);
  if (
    post.kind !== 'POLL' ||
    !p ||
    !uuid(p.id) ||
    (expected.question
      ? p.question !== expected.question
      : p.question != null && p.question !== '') ||
    p.multipleChoice !== expected.multipleChoice ||
    !created ||
    !closes ||
    !exactDuration(created, closes, p.closesAt, expected.durationSeconds) ||
    !Array.isArray(p.options) ||
    p.options.length !== expected.options.length
  )
    return false;
  const ids = new Set<string>();
  return p.options.every((value: unknown, index: number) => {
    const row = object(value);
    if (
      !row ||
      !uuid(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      row.label !== expected.options[index]
    )
      return false;
    ids.add(row.id.toLowerCase());
    return true;
  });
}
