import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { readOwnScope } from '../../../pages/managed-pages-read';
import { CreateTextStoryForm } from './CreateTextStoryForm';
export const metadata: Metadata = {
  title: 'Create text story',
  robots: { index: false, follow: false },
};
export default async function NewTextStoryPage() {
  const scope = await readOwnScope();
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Create a text story"
        description="Publish a plain-text story as your own account."
        action={
          <Link href="/content/stories" prefetch={false} className="nx-btn-secondary">
            Back to story history
          </Link>
        }
      />
      {scope.status === 'ready' ? (
        <CreateTextStoryForm key={scope.value.actor} owner={scope.value.actor} />
      ) : scope.status === 'denied' ? (
        <AccessNotice what="story creation" />
      ) : (
        <>
          <ErrorNote message="Your current account could not be confirmed." />
          <Link href="/content/stories/new" prefetch={false} className="nx-btn-secondary">
            Try again
          </Link>
        </>
      )}
    </div>
  );
}
