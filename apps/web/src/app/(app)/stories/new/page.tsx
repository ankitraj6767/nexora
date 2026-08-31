import Link from 'next/link';
import type { Metadata } from 'next';
import { CreateStoryForm } from './CreateStoryForm';

export const metadata: Metadata = { title: 'Add to your story' };

export default function NewStoryPage() {
  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">Add to your story</h1>
          <p className="mt-4 text-sm text-text-muted">Visible for 24 hours.</p>
        </div>
        <Link href="/stories" className="nx-btn-ghost px-12">
          Cancel
        </Link>
      </header>
      <CreateStoryForm />
    </div>
  );
}
