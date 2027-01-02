import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { NOINDEX } from '@/lib/seo';
import { standaloneUuid } from '@/lib/standalone-audience';
import { currentPasskeyBinding } from '../../../settings/security/passkey-session';
import { readStandaloneAudience } from './actions';
import { StandaloneAudienceForm } from './StandaloneAudienceForm';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('post.standaloneAudience.title'), robots: NOINDEX };
}
export default async function StandaloneAudiencePage({
  params,
}: {
  params: Promise<{ postId: string }>;
}) {
  const { postId } = await params;
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const ownerId =
    viewer?.kind === 'signed-in' &&
    viewer.me.isSelf === true &&
    typeof viewer.me.userId === 'string' &&
    standaloneUuid.test(viewer.me.userId)
      ? viewer.me.userId
      : undefined;
  const binding =
    ownerId && standaloneUuid.test(postId)
      ? await currentPasskeyBinding(ownerId).catch(() => null)
      : null;
  const read =
    ownerId && binding
      ? await readStandaloneAudience(postId, ownerId, binding)
      : ({ kind: 'unavailable' } as const);
  return (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('post.standaloneAudience.title')}</h1>
        <p className="mt-8 text-sm text-text-muted">{t('post.standaloneAudience.lead')}</p>
      </header>
      {read.kind === 'ready' && ownerId && binding ? (
        <StandaloneAudienceForm
          key={`${ownerId}:${binding}:${postId}`}
          postId={postId}
          ownerId={ownerId}
          binding={binding}
          initial={read.audience}
          initialRevision={read.revision}
        />
      ) : (
        <div role="alert" className="nx-card p-16 space-y-8">
          <p>{t('post.standaloneAudience.unavailable')}</p>
          {standaloneUuid.test(postId) ? (
            <a href={`/posts/${postId}/audience`} className="nx-btn-secondary">
              {t('common.retry')}
            </a>
          ) : null}
        </div>
      )}
      <a href={standaloneUuid.test(postId) ? `/p/${postId}` : '/feed'} className="nx-btn-secondary">
        {t(standaloneUuid.test(postId) ? 'post.standaloneAudience.back' : 'nav.home')}
      </a>
    </div>
  );
}
