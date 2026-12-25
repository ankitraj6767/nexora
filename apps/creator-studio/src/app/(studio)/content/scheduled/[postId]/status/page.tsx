import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { readScheduledStatusDetail } from './read-status';

export const metadata: Metadata = { title: 'Post status' };

const MESSAGE = {
  scheduled: 'This post was still scheduled when checked.',
  published: 'This post was already published when checked.',
  unavailable:
    'This post is unavailable. That does not confirm it was cancelled, published, or moved.',
  unconfirmed: 'We could not confirm the current status of this post.',
} as const;

export default async function ScheduledStatusPage({
  params,
}: {
  params: Promise<{ postId: string }>;
}) {
  const { postId } = await params;
  const detail = await readScheduledStatusDetail(postId);
  return (
    <>
      <PageHeader title="Post status" description="This check does not change the post." />
      <p role="status" className="nx-card mb-16 p-16 text-text">
        {MESSAGE[detail.status]}
      </p>
      {detail.status === 'scheduled' ? (
        <p className="nx-card mb-16 p-16 text-text">
          Current scheduled time (UTC):{' '}
          <time dateTime={detail.scheduledFor}>{detail.scheduledFor}</time>
        </p>
      ) : null}
      <Link href="/content/scheduled" prefetch={false} className="nx-btn-secondary">
        Scheduled posts
      </Link>
    </>
  );
}
