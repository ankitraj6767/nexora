'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import {
  handleShape,
  matchesOwnHandle,
  readAvailability,
  readChanged,
  userIdShape,
  type Availability,
  type Changed,
} from './handle-receipts';

type Failed = {
  kind: 'invalid' | 'stale' | 'unavailable' | 'refused' | 'rateLimited' | 'unconfirmed';
};
export type CheckResult = { kind: 'checked'; availability: Availability } | Failed;
export type ChangeResult = { kind: 'changed'; receipt: Changed } | Failed;

const exactRead = {
  expectedStatus: 200,
  rejectRedirect: true,
  noRetry: true,
  boundedJsonBytes: 65536,
} as const;

function validInputs(userId: string, current: string, wanted: string): boolean {
  return (
    typeof userId === 'string' &&
    typeof current === 'string' &&
    typeof wanted === 'string' &&
    userIdShape.test(userId) &&
    handleShape.test(current) &&
    handleShape.test(wanted) &&
    current !== wanted
  );
}

/** Pin both actions to the currently rendered account, using the same request's cookies without refresh/replay. */
async function ownAccountMatches(userId: string, current: string): Promise<boolean> {
  return matchesOwnHandle(await api<unknown>('/api/v1/users/me', exactRead), userId, current);
}

function refusal(error: unknown, mutation: boolean): Failed {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return { kind: 'stale' };
    if (error.status === 429) return { kind: 'rateLimited' };
    if (error.status >= 400 && error.status < 500 && error.status !== 408)
      return { kind: 'refused' };
  }
  return { kind: mutation ? 'unconfirmed' : 'unavailable' };
}

export async function checkHandle(
  userId: string,
  current: string,
  wanted: string,
): Promise<CheckResult> {
  if (!validInputs(userId, current, wanted)) return { kind: 'invalid' };
  try {
    if (!(await ownAccountMatches(userId, current))) return { kind: 'stale' };
    const receipt = readAvailability(
      await api<unknown>(
        `/api/v1/users/handles/${encodeURIComponent(wanted)}/availability`,
        exactRead,
      ),
      wanted,
    );
    return receipt ? { kind: 'checked', availability: receipt } : { kind: 'unavailable' };
  } catch (error) {
    return refusal(error, false);
  }
}

export async function changeHandle(
  userId: string,
  current: string,
  wanted: string,
): Promise<ChangeResult> {
  if (!validInputs(userId, current, wanted)) return { kind: 'invalid' };
  try {
    if (!(await ownAccountMatches(userId, current))) return { kind: 'stale' };
  } catch (error) {
    return refusal(error, false);
  }
  try {
    // Exactly one write. No credential refresh or automatic retry for an uncertain outcome.
    const receipt = readChanged(
      await api<unknown>('/api/v1/users/me/handle', {
        ...exactRead,
        method: 'PATCH',
        body: { handle: wanted },
      }),
      userId,
      current,
      wanted,
    );
    if (!receipt) return { kind: 'unconfirmed' };
    revalidatePath('/settings/profile');
    revalidatePath(`/u/${current}`);
    revalidatePath(`/u/${wanted}`);
    revalidatePath('/', 'layout');
    return { kind: 'changed', receipt };
  } catch (error) {
    return refusal(error, true);
  }
}
