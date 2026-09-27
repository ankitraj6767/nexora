import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { videoUploadAvailable } from '@/lib/capabilities';
import { CreateReelForm } from './CreateReelForm';

export const metadata: Metadata = { title: 'New reel' };

/** Upload a short video. Only reachable when the server can transcode; otherwise back to the reels wall. */
export default async function NewReelPage() {
  if (!(await videoUploadAvailable())) {
    redirect('/reels');
  }
  return (
    <div className="mx-auto max-w-message space-y-16">
      <div>
        <Link
          href="/reels"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Reels
        </Link>
        <h1 className="mt-4 text-xl">New reel</h1>
        <p className="mt-4 text-sm text-text-muted">
          A video up to three minutes long. It is processed after you publish, usually within a
          minute.
        </p>
      </div>
      <CreateReelForm />
    </div>
  );
}
