import { isUuid } from './post-receipt';
import type { OwnedMediaChoice } from './owned-media';
import { checkedPlaceDraft } from './place-draft';
import { checkedPrivacy, type PostPrivacy } from './post-privacy';
import { checkedPollDraft, type PollDraft } from './poll-draft';
import { localToInstant, toLocalInput } from './schedule-copy';

export const STUDIO_AUDIENCES = [
  'PUBLIC',
  'FOLLOWERS',
  'FRIENDS',
  'CLOSE_FRIENDS',
  'PRIVATE',
] as const;
type Audience = (typeof STUDIO_AUDIENCES)[number];
type MediaRef = Pick<OwnedMediaChoice, 'assetId' | 'kind'>;
export type StudioDraft = {
  body: string;
  audience: Audience;
  authorPageId: string;
  scheduling: boolean;
  when: string;
  scheduledFor: string;
  media: MediaRef[];
  poll?: PollDraft;
  privacy?: PostPrivacy;
  placeName?: string;
  reviewRequired: boolean;
};
const KEY_PREFIX = 'nx_studio_draft:v1:';
export function draftStorageKey(owner?: string): string | null {
  return isUuid(owner) ? KEY_PREFIX + owner.toLowerCase() : null;
}
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const audience = (v: unknown): v is Audience =>
  typeof v === 'string' && (STUDIO_AUDIENCES as readonly string[]).includes(v);
const kinds = ['IMAGE', 'VIDEO', 'GIF'] as const;
const kind = (v: unknown): v is MediaRef['kind'] =>
  typeof v === 'string' && (kinds as readonly string[]).includes(v);
const localTime = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  if (v === '') return true;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return false;
  const t = new Date(v + 'Z');
  return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 16) === v;
};
const utcTime = (v: unknown): v is string =>
  typeof v === 'string' &&
  (v === '' ||
    (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString() === v));
export function checkedDraft(raw: unknown): StudioDraft | null {
  const v = object(raw);
  if (
    !v ||
    typeof v.body !== 'string' ||
    v.body.length > 20000 ||
    !audience(v.audience) ||
    typeof v.authorPageId !== 'string' ||
    (v.authorPageId !== '' && !isUuid(v.authorPageId)) ||
    typeof v.scheduling !== 'boolean' ||
    !localTime(v.when) ||
    !utcTime(v.scheduledFor) ||
    (!v.scheduling && v.scheduledFor !== '') ||
    (v.scheduledFor !== '' && v.when === '') ||
    typeof v.reviewRequired !== 'boolean' ||
    !Array.isArray(v.media) ||
    v.media.length > 50
  )
    return null;
  const media: MediaRef[] = [],
    seen = new Set<string>();
  for (const value of v.media as unknown[]) {
    const r = object(value);
    if (!r || !isUuid(r.assetId) || !kind(r.kind) || seen.has(r.assetId.toLowerCase())) return null;
    seen.add(r.assetId.toLowerCase());
    media.push({ assetId: r.assetId, kind: r.kind });
  }
  const poll = v.poll === undefined ? undefined : checkedPollDraft(v.poll);
  const privacy = v.privacy === undefined ? undefined : checkedPrivacy(v.privacy);
  if (privacy === null) return null;
  const placeName = v.placeName === undefined ? undefined : checkedPlaceDraft(v.placeName);
  if (placeName === null) return null;
  if (poll === null || (poll && (v.scheduling || media.length > 0))) return null;
  return {
    body: v.body,
    audience: v.audience,
    authorPageId: v.authorPageId,
    scheduling: v.scheduling,
    when: v.when,
    scheduledFor: v.scheduledFor,
    media,
    ...(poll ? { poll } : {}),
    ...(privacy ? { privacy } : {}),
    ...(placeName ? { placeName } : {}),
    reviewRequired: v.reviewRequired,
  };
}
export function createDraft(
  body: string,
  audienceValue: string,
  authorPageId: string,
  scheduling: boolean,
  when: string,
  media: readonly OwnedMediaChoice[],
  reviewRequired: boolean,
  poll?: PollDraft | null,
  privacy?: PostPrivacy | null,
  placeName?: string,
): StudioDraft | null {
  return checkedDraft({
    body,
    audience: audienceValue,
    authorPageId,
    scheduling,
    when,
    scheduledFor: scheduling ? localToInstant(when) : '',
    media,
    ...(poll ? { poll } : {}),
    ...(privacy ? { privacy } : {}),
    ...(placeName ? { placeName } : {}),
    reviewRequired,
  });
}
export function restoredTime(draft: StudioDraft): { when: string; requiresReview: boolean } {
  if (!draft.scheduledFor) return { when: draft.when, requiresReview: false };
  const when = toLocalInput(new Date(draft.scheduledFor));
  // A repeated daylight-saving minute cannot be represented uniquely by this native input.
  return { when, requiresReview: localToInstant(when) !== draft.scheduledFor };
}
export type DraftRead =
  | { status: 'missing' }
  | { status: 'ready'; draft: StudioDraft }
  | { status: 'invalid' }
  | { status: 'unavailable' };
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function tabDraftStorage(): StoragePort | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}
export function readDraft(storage: StoragePort | null, key: string): DraftRead {
  try {
    if (!storage) return { status: 'unavailable' };
    const raw = storage.getItem(key);
    if (raw === null) return { status: 'missing' };
    if (raw.length > 100000) return { status: 'invalid' };
    try {
      const draft = checkedDraft(JSON.parse(raw));
      return draft ? { status: 'ready', draft } : { status: 'invalid' };
    } catch {
      return { status: 'invalid' };
    }
  } catch {
    return { status: 'unavailable' };
  }
}
export function saveDraft(
  storage: StoragePort | null,
  key: string,
  draft: StudioDraft | null,
): boolean {
  try {
    const value = checkedDraft(draft);
    if (!storage || !value) return false;
    if (
      value.body === '' &&
      value.media.length === 0 &&
      !value.poll &&
      !value.privacy &&
      !value.placeName &&
      !value.reviewRequired
    )
      storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
export function discardDraft(storage: StoragePort | null, key: string): boolean {
  try {
    if (!storage) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
