import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { CreatePageForm } from './CreatePageForm';

export const metadata: Metadata = { title: 'Create page' };

export default function NewPagePage() {
  return (
    <div className="mx-auto max-w-feed">
      <PageHeader
        title="Create a page"
        description="A public presence for a business, brand or public figure."
        action={
          <Link href="/pages" className="nx-btn-ghost">
            Cancel
          </Link>
        }
      />
      <CreatePageForm />
    </div>
  );
}
