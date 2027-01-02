import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { readAudiencePost } from './actions';
import { ChangeAudienceForm } from './ChangeAudienceForm';
export const metadata: Metadata = {
  title: 'Change post audience',
  robots: { index: false, follow: false },
};
export default async function AudiencePage({ params }: { params: Promise<{ postId: string }> }) {
  const { postId } = await params;
  const result = await readAudiencePost(postId);
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Change post audience"
        description="Choose an audience for your eligible standalone personal published post."
        action={
          <Link href="/content/published" prefetch={false} className="nx-btn-secondary">
            Back to published posts
          </Link>
        }
      />
      {result.status === 'ready' ? (
        <ChangeAudienceForm key={result.post.owner + ':' + result.post.id} initial={result.post} />
      ) : result.status === 'denied' ? (
        <AccessNotice what="this post" />
      ) : (
        <ErrorNote message="This current post could not be confirmed for standalone audience editing. Return to published posts to review it." />
      )}
    </div>
  );
}
