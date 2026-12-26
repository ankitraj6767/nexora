'use server';

import { api, ApiError } from '@/lib/api';
import { checkedVerification } from './audit-receipt';
import type { ChainVerification } from '@/lib/types';

/**
 * Runs the audit chain verifier.
 *
 * No window: the full walk from genesis is the only run that anchors at the real first row of each shard.
 * A bounded window has to trust its first row, because starting mid-chain means the correct predecessor
 * hash is whatever the previous row says it is — so a windowed pass is a weaker claim, and offering the
 * window as the default here would quietly make every result weaker than it looks.
 */
export async function verifyChain(): Promise<
  { verification: ChainVerification } | { error: string }
> {
  try {
    const verification = checkedVerification(
      await api<unknown>('/api/v1/admin/audit/verify', {
        method: 'POST',
        cache: 'no-store',
        expectedStatus: 200,
        noRetry: true,
      }),
    );
    return verification
      ? { verification }
      : {
          error:
            'Audit verification response could not be confirmed. No integrity conclusion can be made.',
        };
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return {
      error: 'Audit verification could not be confirmed. No integrity conclusion can be made.',
    };
  }
}
