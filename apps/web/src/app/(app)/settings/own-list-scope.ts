import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from './security/passkey-session';
import { verifyCurrentStepUpScope } from './security/step-up-actions';

export interface OwnListScope {
  userId: string;
  binding: string;
}

export async function ownListScope(): Promise<OwnListScope | null> {
  try {
    const viewer = await getViewer();
    const userId =
      viewer?.kind === 'signed-in' && viewer.me.isSelf === true ? viewer.me.userId : undefined;
    if (!userId) return null;
    const binding = await currentPasskeyBinding(userId);
    if (!binding || !(await verifyCurrentStepUpScope(userId, binding)).ok) return null;
    return { userId, binding };
  } catch {
    return null;
  }
}
