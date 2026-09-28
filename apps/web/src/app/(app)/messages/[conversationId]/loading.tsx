import { getT } from '@/i18n/server';

/**
 * Conversation skeleton.
 *
 * Alternates left and right so the shape reads as a conversation rather than as a list, and varies bubble
 * widths so it does not look like a table. The header and the composer are both drawn at their real
 * heights, because they are the two elements that would otherwise shift the whole message column when
 * they appear.
 */
export default async function ConversationLoading() {
  const t = await getT();
  // Left/right and a width class per bubble. Fixed rather than random: a skeleton that differs between
  // renders draws attention to itself, and under React's double render in development a random layout
  // visibly changes before any content arrives.
  const bubbles = [
    { own: false, width: 'w-3/4' },
    { own: true, width: 'w-1/2' },
    { own: false, width: 'w-2/3' },
    { own: false, width: 'w-1/3' },
    { own: true, width: 'w-3/5' },
    { own: false, width: 'w-1/2' },
  ] as const;

  return (
    <div className="space-y-16" aria-busy="true">
      <span className="sr-only">{t('messages.loadingConversation')}</span>

      <div className="nx-card flex items-center gap-12 p-12">
        <div className="nx-skeleton size-40 shrink-0 rounded-full" />
        <div className="min-w-0 flex-1 space-y-6">
          <div className="nx-skeleton h-16 w-96" />
          <div className="nx-skeleton h-12 w-64" />
        </div>
        <div className="nx-skeleton h-tap w-80 shrink-0 rounded-md" />
      </div>

      <div className="space-y-8">
        {bubbles.map((bubble, index) => (
          <div key={index} className={`flex ${bubble.own ? 'justify-end' : 'justify-start'}`}>
            <div className={`nx-skeleton h-40 rounded-lg ${bubble.width}`} />
          </div>
        ))}
      </div>

      <div className="nx-card space-y-8 p-12">
        <div className="nx-skeleton h-48 w-full rounded-md" />
        <div className="flex items-center gap-8">
          <div className="nx-skeleton h-12 w-96" />
          <div className="nx-skeleton ms-auto h-tap w-80 rounded-md" />
        </div>
      </div>
    </div>
  );
}
