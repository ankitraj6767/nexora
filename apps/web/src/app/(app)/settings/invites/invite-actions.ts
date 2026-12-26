'use server';

import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteUrl } from '@/lib/seo';
import { INVITE_EXPIRY_DAYS, INVITE_MAX_USES, joinPath } from '@/lib/invites';
import type { InviteView } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../../actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { readRevokedInvite } from './invite-readback';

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Native InviteLinkService mints 16 random bytes, unpadded base64url.
const INVITE_TOKEN = /^[A-Za-z0-9_-]{22}$/;

function exactMint(
  data: unknown,
  maxUses: number | undefined,
  expiresAt: string | undefined,
): { token: string; invite: InviteView } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const { token, invite } = data as { token?: unknown; invite?: unknown };
  if (
    typeof token !== 'string' ||
    !INVITE_TOKEN.test(token) ||
    !invite ||
    typeof invite !== 'object' ||
    Array.isArray(invite)
  )
    return null;
  const view = invite as Record<string, unknown>;
  if (
    typeof view.id !== 'string' ||
    !UUID.test(view.id) ||
    typeof view.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(view.createdAt)) ||
    view.useCount !== 0 ||
    view.status !== 'ACTIVE' ||
    view.revokedAt != null ||
    (view.maxUses ?? undefined) !== maxUses ||
    (expiresAt === undefined
      ? view.expiresAt != null
      : typeof view.expiresAt !== 'string' || Date.parse(view.expiresAt) !== Date.parse(expiresAt))
  )
    return null;

  return {
    token,
    invite: {
      id: view.id,
      useCount: 0,
      status: 'ACTIVE',
      createdAt: view.createdAt,
      ...(maxUses !== undefined ? { maxUses } : {}),
      ...(typeof view.expiresAt === 'string' ? { expiresAt: view.expiresAt } : {}),
    },
  };
}

/**
 * Mints a link.
 *
 * @param maxUses       1–1000, or undefined for unlimited
 * @param expiresInDays one of `INVITE_EXPIRY_DAYS`, or undefined for no expiry. Turned into an instant here,
 *                      on the server's clock, so a skewed browser clock cannot land outside the API's bounds.
 */
export async function createInvite(
  userId: string,
  binding: string,
  input: {
    maxUses?: number;
    expiresInDays?: number;
  },
): Promise<CreateInviteResult> {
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

  const unconfirmed = { ok: false, error: t('invites.createUnconfirmed'), code: 'UNCONFIRMED' };
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return unconfirmed;
    let completeJson = false;
    const receipt = await api<unknown>('/api/v1/invites', {
      method: 'POST',
      body: {
        ...(maxUses !== undefined ? { maxUses } : {}),
        ...(expiresAt ? { expiresAt } : {}),
      },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders: (headers) => {
        completeJson =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ===
            'application/json';
      },
    });
    const created = completeJson ? exactMint(receipt, maxUses, expiresAt) : null;
    return created && (await verifyCurrentStepUpScope(userId, binding)).ok
      ? { ok: true, url: absoluteUrl(joinPath(created.token)), invite: created.invite }
      : unconfirmed;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status)
    ) {
      return failure(error);
    }
    return unconfirmed;
  }
}

/** Revokes one of the caller's links. Idempotent on the server; somebody else's link is a 404. */
export async function revokeInvite(
  userId: string,
  binding: string,
  inviteId: string,
  cursor?: string,
): Promise<ActionResult> {
  const t = await getT();
  const uncertain = { ok: false, code: 'UNCONFIRMED', error: t('invites.revokeUnconfirmed') };
  if (
    typeof inviteId !== 'string' ||
    !UUID.test(inviteId) ||
    (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096))
  )
    return uncertain;
  try {
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return uncertain;
    await api<void>(`/api/v1/invites/${encodeURIComponent(inviteId)}`, {
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    });
    if (!(await verifyCurrentStepUpScope(userId, binding)).ok) return uncertain;
    return (await readRevokedInvite(inviteId, cursor).catch(() => false))
      ? { ok: true }
      : uncertain;
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![401, 403, 408, 409].includes(error.status) &&
      error.code !== 'UNKNOWN'
    )
      return failure(error);
    return uncertain;
  }
}
