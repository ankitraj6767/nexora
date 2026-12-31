import type { Metadata } from 'next';
import type { Schemas } from '@nexora/contracts';
import { api, ApiError } from '@/lib/api';
import { getViewer } from '@/lib/viewer';
import { getFormatLocale, getT } from '@/i18n/server';
import { NOINDEX } from '@/lib/seo';
import type { ConversationView } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { collapsesAsBlocked } from '@/lib/blocked-messages';
import { BlockedMessageGate } from '../../BlockedMessageGate';
import { MessageMedia } from '../../MessageMedia';
import {
  canViewGroupGallery,
  exactGalleryId,
  galleryHref,
  galleryPage,
  validGalleryCursor,
} from './gallery';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('messages.galleryTitle'), robots: NOINDEX };
}

export default async function GroupMediaPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { conversationId } = await params;
  const { cursor: requested } = await searchParams;
  const [t, locale] = await Promise.all([getT(), getFormatLocale()]);
  const cursor = validGalleryCursor(requested) ? requested : undefined;
  const malformed = requested !== undefined && cursor === undefined;
  let verified = false;
  let viewerId = '';
  let result: ReturnType<typeof galleryPage> = null;
  let invalid = malformed;
  let denied = false;

  try {
    if (exactGalleryId(conversationId)) {
      const viewer = await getViewer();
      if (viewer.kind === 'signed-in' && exactGalleryId(viewer.me.userId)) {
        viewerId = viewer.me.userId;
        const view = await api<ConversationView>(`/api/v1/conversations/${conversationId}`, {
          expectedStatus: 200,
          cache: 'no-store',
          noRetry: true,
          rejectRedirect: true,
        });
        verified = canViewGroupGallery(view, conversationId, viewerId);
      }
    }
    if (verified && !malformed) {
      const query = new URLSearchParams({ limit: '30' });
      if (cursor !== undefined) query.set('cursor', cursor);
      const page = await api<Schemas['PageMessageView']>(
        `/api/v1/conversations/${conversationId}/media/page?${query}`,
        { expectedStatus: 200, cache: 'no-store', noRetry: true, rejectRedirect: true },
      );
      result = galleryPage(page, conversationId, cursor);
    }
  } catch (error) {
    denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
    invalid =
      verified &&
      error instanceof ApiError &&
      error.status === 400 &&
      error.code === 'INVALID_CURSOR';
  }

  const home = exactGalleryId(conversationId) ? galleryHref(conversationId) : '/messages';
  return (
    <section aria-labelledby="gallery-heading" className="space-y-16">
      <a
        className="nx-btn-ghost"
        href={verified && !denied ? `/messages/${conversationId}/details` : '/messages'}
      >
        {t(verified && !denied ? 'messages.galleryBack' : 'messages.backToInbox')}
      </a>
      <h1 id="gallery-heading" className="text-xl font-bold text-text">
        {t('messages.galleryTitle')}
      </h1>
      {result ? (
        <>
          {result.items.length === 0 ? (
            <p className="nx-card p-16 text-text-muted">
              {t(result.nextCursor ? 'messages.galleryEmptyMore' : 'messages.galleryEmpty')}
            </p>
          ) : (
            <ul className="space-y-12">
              {result.items.map((message) => {
                const own = message.senderId === viewerId;
                const content = (
                  <article className="nx-card space-y-8 p-12">
                    <time className="text-xs text-text-muted" dateTime={message.sentAt}>
                      {absoluteTime(message.sentAt, locale)}
                    </time>
                    <MessageMedia media={message.attachments} own={false} />
                  </article>
                );
                return (
                  <li key={JSON.stringify([viewerId, conversationId, message.id])}>
                    {collapsesAsBlocked(message, viewerId) ? (
                      <BlockedMessageGate messageId={message.id} isOwn={own}>
                        {content}
                      </BlockedMessageGate>
                    ) : (
                      content
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <nav className="flex flex-wrap gap-8" aria-label={t('messages.galleryTitle')}>
            {cursor !== undefined ? (
              <a className="nx-btn-secondary" href={home}>
                {t('messages.galleryFirst')}
              </a>
            ) : null}
            {result.nextCursor !== null ? (
              <a className="nx-btn-secondary" href={galleryHref(conversationId, result.nextCursor)}>
                {t('messages.galleryEarlier')}
              </a>
            ) : null}
          </nav>
        </>
      ) : (
        <div role="alert" className="nx-card space-y-8 p-16">
          <p>
            {t(
              verified && invalid && !denied
                ? 'messages.galleryInvalidCursor'
                : 'messages.galleryUnavailable',
            )}
          </p>
          {!denied && exactGalleryId(conversationId) ? (
            <a
              className="nx-btn-secondary"
              href={verified && invalid ? home : galleryHref(conversationId, cursor)}
            >
              {t(verified && invalid ? 'messages.galleryFirst' : 'common.retry')}
            </a>
          ) : null}
        </div>
      )}
    </section>
  );
}
