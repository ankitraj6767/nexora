import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import type { PageRole, PageView } from '@/lib/types';
import { getT } from '@/i18n/server';

/**
 * Shared pieces of the page-management screens (edit, roles, insights).
 *
 * The role rules mirror `PageRole` on the server: an admin (the owner is one) manages settings and roles;
 * every role holder, analysts included, reads insights. These decide only which links and screens are offered —
 * the server enforces each one and answers 403 regardless.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPageAdmin(role: PageRole | undefined): boolean {
  return role === 'ADMIN' || role === 'OWNER';
}

export function canReadPageInsights(role: PageRole | undefined): boolean {
  return role !== undefined;
}

/** The page by id, or the not-found page — a draft is 404 to a non-role-holder, and that is not ours to undo. */
export async function loadManagedPage(pageId: string): Promise<PageView> {
  if (!UUID.test(pageId)) {
    notFound();
  }
  try {
    return await api<PageView>(`/api/v1/pages/${pageId}`);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      notFound();
    }
    throw error;
  }
}

export async function ManageHeader({
  page,
  title,
  lead,
}: {
  page: PageView;
  title: string;
  lead?: string;
}) {
  const t = await getT();
  return (
    <header className="flex items-start gap-12">
      <Link
        href={`/pages/${page.id}`}
        aria-label={t('pages.manage.backToPage', { name: page.name })}
        className="nx-btn-ghost px-8"
      >
        <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
          ←
        </span>
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold text-text">{title}</h1>
        <p className="truncate text-xs text-text-muted">{page.name}</p>
        {lead ? <p className="mt-4 text-sm text-text-muted">{lead}</p> : null}
      </div>
    </header>
  );
}

/** Said plainly rather than rendered as a broken screen: these tools belong to another role. */
export async function ManageRefused({ page, adminOnly }: { page: PageView; adminOnly: boolean }) {
  const t = await getT();
  return (
    <div className="nx-card p-24 text-center">
      <p className="text-sm font-medium text-text">{t('pages.manage.refusedTitle')}</p>
      <p className="mx-auto mt-8 max-w-prose text-xs text-text-muted">
        {adminOnly ? t('pages.manage.refusedAdmin') : t('pages.manage.refusedRole')}
      </p>
      <Link href={`/pages/${page.id}`} className="nx-btn-secondary mt-16">
        {t('pages.manage.backToPage', { name: page.name })}
      </Link>
    </div>
  );
}
