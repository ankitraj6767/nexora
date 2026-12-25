import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { videoUploadAvailable } from '@/lib/capabilities';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { CreateReelForm } from './CreateReelForm';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('reels.newReel') };
}

/** Upload a short video. Only reachable when the server can transcode; otherwise back to the reels wall. */
export default async function NewReelPage() {
  if (!(await videoUploadAvailable())) {
    redirect('/reels');
  }
  const t = await getT();
  const viewer = await getViewer();
  if (viewer.kind !== 'signed-in' || !viewer.me.userId || !viewer.me.handle) {
    redirect('/reels');
  }
  return (
    <div className="mx-auto max-w-message space-y-16">
      <div>
        <Link
          href="/reels"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('nav.reels')}
        </Link>
        <h1 className="mt-4 text-xl">{t('reels.newReel')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('reels.newLead')}</p>
      </div>
      <CreateReelForm
        key={viewer.me.userId}
        viewerId={viewer.me.userId}
        handle={viewer.me.handle}
      />
    </div>
  );
}
