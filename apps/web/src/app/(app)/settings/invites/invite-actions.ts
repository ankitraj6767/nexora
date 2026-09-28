'use server';

import { revalidatePath } from 'next/cache';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteUrl } from '@/lib/seo';
import { INVITE_EXPIRY_DAYS, INVITE_MAX_USES, joinPath } from '@/lib/invites';
import type { CreatedInvite, InviteView } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../../actions';

/**
 * The caller's own invite links — `socialgraph/web/InviteController`.
 *
 * <h2>The token crosses into the browser exactly once</h2>
 * `POST /invites` returns the token in its response and never again (only a hash is stored). It is turned into
 * the shareable URL here and handed to the one component that asked, which shows it until dismissed. Nothing
 * caches it, and the list below the form never carries it.
 */

export interface CreateInviteResult extends ActionResult {
  /** The shareable `/join/{token}` URL. Present only on success, and only in this response. */
  url?: string;
  invite?: InviteView;
}

async function failure(error: unknown): Promise<ActionResult> {
  if (error instanceof ApiError) {
    // 429 is the 20-a-day mint limit. Normalised to one code so the form can show its own copy for it.
    if (error.status === 429) {
      return { ok: false, error: error.message, code: 'RATE_LIMITED' };
    }
    return {
      ok: false,
      error: error.fieldMessage('maxUses') ?? error.fieldMessage('expiresAt') ?? error.message,
      code: error.code,
    };
  }
  const t = await getT();
  return { ok: false, error: t('common.unreachable', { brand: brand.name }) };
}

/**
 * Mints a link.
 *
 * @param maxUses       1–1000, or undefined for unlimited
 * @param expiresInDays one of `INVITE_EXPIRY_DAYS`, or undefined for no expiry. Turned into an instant here,
 *                      on the server's clock, so a skewed browser clock cannot land outside the API's bounds.
 */
export async function createInvite(input: {
  maxUses?: number;
  expiresInDays?: number;
}): Promise<CreateInviteResult> {
  const t = await getT();
  const { maxUses, expiresInDays } = input;
  if (
    maxUses !== undefined &&
    (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > INVITE_MAX_USES)
  ) {
    return {
      ok: false,
      error: t('invites.maxUsesInvalid', { max: INVITE_MAX_USES }),
      code: 'VALIDATION',
    };
  }
  if (
    expiresInDays !== undefined &&
    !(INVITE_EXPIRY_DAYS as readonly number[]).includes(expiresInDays)
  ) {
    return { ok: false, error: t('invites.createFailed'), code: 'VALIDATION' };
  }
  const expiresAt =
    expiresInDays === undefined
      ? undefined
      : new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  try {
    const created = await api<CreatedInvite>('/api/v1/invites', {
      method: 'POST',
      body: {
        ...(maxUses !== undefined ? { maxUses } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      },
    });
    revalidatePath('/settings/invites');
    return { ok: true, url: absoluteUrl(joinPath(created.token)), invite: created.invite };
  } catch (error) {
    return failure(error);
  }
}

/** Revokes one of the caller's links. Idempotent on the server; somebody else's link is a 404. */
export async function revokeInvite(inviteId: string): Promise<ActionResult> {
  const t = await getT();
  if (!/^[0-9a-f-]{36}$/i.test(inviteId)) {
    return { ok: false, error: t('invites.revokeFailed') };
  }
  try {
    await api<void>(`/api/v1/invites/${encodeURIComponent(inviteId)}`, { method: 'DELETE' });
  } catch (error) {
    return failure(error);
  }
  revalidatePath('/settings/invites');
  return { ok: true };
}
