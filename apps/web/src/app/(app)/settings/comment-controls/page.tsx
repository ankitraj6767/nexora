import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { currentPasskeyBinding } from '../security/passkey-session';
import { readCommentControls } from './actions';
import { CommentControlsForm } from './CommentControlsForm';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.commentControlsPage.title') };
}
export default async function CommentControlsPage() {
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const userId =
    viewer?.kind === 'signed-in' &&
    viewer.me.isSelf === true &&
    typeof viewer.me.userId === 'string'
      ? viewer.me.userId
      : undefined;
  const binding = userId ? await currentPasskeyBinding(userId).catch(() => null) : null;
  const controls =
    userId && binding
      ? await readCommentControls(userId, binding)
      : ({ kind: 'unavailable' } as const);
  return (
    <div className="space-y-24">
      <header>
        <a href="/settings" className="nx-focusable text-sm text-text-muted underline">
          {t('settings.back')}
        </a>
        <h1 className="mt-4 text-xl">{t('settings.commentControlsPage.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('settings.commentControlsPage.lead')}</p>
      </header>
      {controls.kind === 'ready' && userId && binding ? (
        <CommentControlsForm
          key={userId + ':' + binding}
          userId={userId}
          binding={binding}
          initial={controls.value}
        />
      ) : (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>
            {t(
              controls.kind === 'denied'
                ? 'settings.commentControlsPage.denied'
                : 'settings.commentControlsPage.loadError',
            )}
          </p>
          {controls.kind !== 'denied' ? (
            <a href="/settings/comment-controls" className="nx-btn-secondary">
              {t('common.retry')}
            </a>
          ) : null}
        </div>
      )}
    </div>
  );
}
