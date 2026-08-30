import Link from 'next/link';
import type { Metadata } from 'next';
import { CreateCommunityForm } from './CreateCommunityForm';

export const metadata: Metadata = { title: 'Create a community' };

export default function NewCommunityPage() {
  return (
    <section aria-labelledby="new-community-heading" className="space-y-16">
      <div className="flex items-center gap-12">
        <Link href="/communities" aria-label="Back to communities" className="nx-btn-ghost px-8">
          <span aria-hidden="true">←</span>
        </Link>
        <h1 id="new-community-heading" className="text-xl font-bold text-text">
          Create a community
        </h1>
      </div>

      <CreateCommunityForm />
    </section>
  );
}
