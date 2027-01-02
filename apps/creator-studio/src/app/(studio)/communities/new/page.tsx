import type { Metadata } from 'next';
import Link from 'next/link';
import { AccessNotice, ErrorNote, PageHeader } from '@/components/ui';
import { readOwnScope } from '../../pages/managed-pages-read';
import { CreateCommunityForm } from './CreateCommunityForm';

export const metadata: Metadata = { title: 'Create community' };
export default async function NewCommunityPage() {
  const scope = await readOwnScope();
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Create a community"
        description="Choose how people can find and join your new community."
        action={
          <Link href="/communities" prefetch={false} className="nx-btn-ghost">
            Back to communities
          </Link>
        }
      />
      {scope.status === 'ready' ? (
        <CreateCommunityForm key={scope.value.actor} owner={scope.value.actor} />
      ) : scope.status === 'denied' ? (
        <AccessNotice what="community creation" />
      ) : (
        <>
          <ErrorNote message="Your current account could not be confirmed." />
          <Link href="/communities/new" prefetch={false} className="nx-btn-secondary">
            Try again
          </Link>
        </>
      )}
    </div>
  );
}
