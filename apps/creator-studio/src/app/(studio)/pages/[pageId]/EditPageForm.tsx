'use client';

import { useActionState } from 'react';
import { updatePage, type PageFormState } from '../actions';
import type { PageView } from '@/lib/types';

/**
 * Edit a page's details.
 *
 * Pre-filled from the current values. The slug is deliberately not editable — the server refuses to
 * change it, because it is the address people have already linked to. Contact fields left blank are
 * sent as empty strings, which the server treats as "clear this", matching the field-level semantics
 * of `PATCH /pages/{id}`.
 */
export function EditPageForm({ page }: { page: PageView }) {
  const [state, action, pending] = useActionState<PageFormState, FormData>(updatePage, {});

  return (
    <form action={action} className="nx-card space-y-16 p-16" noValidate>
      <input type="hidden" name="pageId" value={page.id} />

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="name" className="nx-label">
          Name
        </label>
        <input id="name" name="name" className="nx-input" defaultValue={page.name} />
      </div>

      <div>
        <label htmlFor="category" className="nx-label">
          Category
        </label>
        <input id="category" name="category" className="nx-input" defaultValue={page.category} />
      </div>

      <div>
        <label htmlFor="description" className="nx-label">
          Description
        </label>
        <textarea
          id="description"
          name="description"
          rows={3}
          className="nx-input resize-y"
          defaultValue={page.description ?? ''}
        />
      </div>

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor="contactEmail" className="nx-label">
            Contact email
          </label>
          <input
            id="contactEmail"
            name="contactEmail"
            type="email"
            className="nx-input"
            defaultValue={page.contactEmail ?? ''}
          />
        </div>
        <div>
          <label htmlFor="contactPhone" className="nx-label">
            Contact phone
          </label>
          <input
            id="contactPhone"
            name="contactPhone"
            className="nx-input"
            defaultValue={page.contactPhone ?? ''}
          />
        </div>
      </div>

      <div>
        <label htmlFor="websiteUrl" className="nx-label">
          Website
        </label>
        <input
          id="websiteUrl"
          name="websiteUrl"
          type="url"
          className="nx-input"
          defaultValue={page.websiteUrl ?? ''}
        />
      </div>

      <div className="flex justify-end">
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  );
}
