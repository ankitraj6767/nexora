import Link from 'next/link';
import type { Metadata } from 'next';
import { CreatePageForm } from './CreatePageForm';

export const metadata: Metadata = { title: 'Create a page' };

export default function NewPagePage() {
  return (
    <div className="space-y-16">
      <header className="flex items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">Create a page</h1>
          <p className="mt-4 text-sm text-text-muted">
            A public presence for a business, brand or public figure.
          </p>
        </div>
        <Link href="/pages" className="nx-btn-ghost px-12">
          Cancel
        </Link>
      </header>
      <CreatePageForm />
    </div>
  );
}
