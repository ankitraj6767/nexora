import { api } from '@/lib/api';
import { sessionBindingForId } from '../passkey-session';
import { readSessionViews } from './session-receipts';
import { verifyCurrentStepUpScope } from '../step-up-actions';

/** No mutation after an unresolved current session or a different selected row. */
export async function verifySessionSelection(
  userId: string,
  binding: string,
  selected?: string,
): Promise<boolean> {
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return false;
    const list = readSessionViews(
      await api<unknown>('/api/v1/auth/sessions', {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 262144,
      }),
    );
    if (!list) return false;
    const current = list.find((row) => row.current);
    return (
      !!current &&
      sessionBindingForId(userId, current.sessionId) === binding &&
      (selected === undefined || list.some((row) => row.sessionId === selected && !row.current))
    );
  } catch {
    return false;
  }
}
