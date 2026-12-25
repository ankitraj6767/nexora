import { api } from '@/lib/api';
import { emailUuid, matchesEmailOwner } from '../security/email-receipts';
import { bindingShape } from '../security/passkey-receipts';
import { currentPasskeyBinding } from '../security/passkey-session';

/** An authenticated own identity, never a public profile projection. */
export async function readProfileScope(
  userId: string,
  binding: string,
  expectedHandle?: string,
): Promise<{ userId: string; handle: string } | null> {
  try {
    if (
      typeof userId !== 'string' ||
      !emailUuid.test(userId) ||
      typeof binding !== 'string' ||
      !bindingShape.test(binding) ||
      (await currentPasskeyBinding(userId)) !== binding
    )
      return null;
    const own = await api<unknown>('/api/v1/users/me', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        if (headers.has('content-range')) throw Error('Incomplete own profile');
      },
    });
    if (
      !matchesEmailOwner(own, userId) ||
      !own ||
      typeof own !== 'object' ||
      !('handle' in own) ||
      typeof own.handle !== 'string' ||
      !own.handle ||
      own.handle.length > 64 ||
      (expectedHandle !== undefined && own.handle !== expectedHandle)
    )
      return null;
    return { userId, handle: own.handle };
  } catch {
    return null;
  }
}
