'use server';
import { api, ApiError } from '@/lib/api';
import { isUuid, ownAuthorId } from '../../post-receipt';
import {
  checkedAudiencePost,
  sameSnapshot,
  exactAudienceChange,
  validAudience,
  type AudiencePost,
  type StandaloneAudience,
} from './receipt';
const READ = { method: 'GET', expectedStatus: 200, cache: 'no-store' } as const;
export type AudienceRead =
  | { status: 'ready'; post: AudiencePost }
  | { status: 'denied' | 'unavailable' };
export type AudienceResult = { saved?: AudiencePost; error?: string; check?: true };
async function actor() {
  return ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
}
export async function readAudiencePost(id: string, expectedOwner?: string): Promise<AudienceRead> {
  if (!isUuid(id) || (expectedOwner !== undefined && !isUuid(expectedOwner)))
    return { status: 'unavailable' };
  try {
    const owner = await actor();
    if (!owner || (expectedOwner !== undefined && expectedOwner !== owner))
      return { status: 'unavailable' };
    const post = checkedAudiencePost(await api<unknown>('/api/v1/posts/' + id, READ), id, owner);
    if (!post || (await actor()) !== owner) return { status: 'unavailable' };
    return { status: 'ready', post };
  } catch (error) {
    return {
      status:
        error instanceof ApiError && [403, 404].includes(error.status) ? 'denied' : 'unavailable',
    };
  }
}
const unknown: AudienceResult = {
  check: true,
  error:
    'The original post or audience change could not be confirmed. Review the current post before making another change. Do not resubmit this draft.',
};
export async function changeAudience(
  base: AudiencePost,
  selected: StandaloneAudience,
): Promise<AudienceResult> {
  if (!base || !isUuid(base.id) || !isUuid(base.owner) || !validAudience(base.audience))
    return unknown;
  if (!validAudience(selected) || selected === base.audience)
    return { error: 'Choose a different available audience.' };
  const fresh = await readAudiencePost(base.id, base.owner);
  if (fresh.status !== 'ready' || !sameSnapshot(base, fresh.post)) return unknown;
  try {
    const receipt = checkedAudiencePost(
      await api<unknown>('/api/v1/posts/' + base.id + '/standalone-audience', {
        method: 'PATCH',
        body: { expectedAudience: base.audience, audience: selected },
        expectedStatus: 200,
        noRetry: true,
      }),
      base.id,
      base.owner,
    );
    if (!receipt || !exactAudienceChange(fresh.post, receipt, selected)) return unknown;
    const latest = await readAudiencePost(base.id, base.owner);
    return latest.status === 'ready' && sameSnapshot(receipt, latest.post)
      ? { saved: latest.post }
      : unknown;
  } catch {
    return unknown;
  }
}
