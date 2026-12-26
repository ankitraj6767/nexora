type InviteActionResult = { ok: boolean; error?: string; receipt?: unknown; unconfirmed?: true };

export type InviteSettlement =
  | { kind: 'confirmed'; sent: number; skipped: number }
  | { kind: 'rejected'; error?: string }
  | { kind: 'unconfirmed' };

export async function settleEventInvite(
  send: (inviteeIds: string[]) => Promise<InviteActionResult>,
  inviteeIds: string[],
): Promise<InviteSettlement> {
  const selected = new Set(inviteeIds);
  if (selected.size === 0 || selected.size !== inviteeIds.length) return { kind: 'rejected' };
  try {
    const result = await send([...inviteeIds]);
    if (result.unconfirmed === true) return { kind: 'unconfirmed' };
    if (result.ok === false) return { kind: 'rejected', error: result.error };
    if (result.ok !== true || !isExactInviteCounts(result.receipt, inviteeIds.length)) {
      return { kind: 'unconfirmed' };
    }
    const { sent, skipped } = result.receipt;
    return { kind: 'confirmed', sent, skipped };
  } catch {
    // Native creation can be committed even if Flight never returns a readable receipt.
    return { kind: 'unconfirmed' };
  }
}

/** Private per-recipient native receipt is validated server-side. Client accepts only the exact
 * aggregate, with a complete conserved count and no extra per-recipient identifiers. */
export function isExactInviteCounts(
  receipt: unknown,
  selected: number,
): receipt is { sent: number; skipped: number } {
  if (!receipt || typeof receipt !== 'object' || Object.keys(receipt).length !== 2) return false;
  const { sent, skipped } = receipt as { sent?: unknown; skipped?: unknown };
  return (
    typeof sent === 'number' &&
    Number.isSafeInteger(sent) &&
    sent >= 0 &&
    typeof skipped === 'number' &&
    Number.isSafeInteger(skipped) &&
    skipped >= 0 &&
    sent + skipped === selected
  );
}

export function isExactInviteReceipt(
  receipt: unknown,
  inviteeIds: readonly string[],
): receipt is { invited: string[]; skipped: number } {
  if (typeof receipt !== 'object' || receipt === null) return false;
  const { invited, skipped } = receipt as { invited?: unknown; skipped?: unknown };
  const selected = new Set(inviteeIds);
  if (
    selected.size === 0 ||
    selected.size !== inviteeIds.length ||
    !Array.isArray(invited) ||
    typeof skipped !== 'number' ||
    !Number.isSafeInteger(skipped) ||
    skipped < 0 ||
    invited.length + skipped !== selected.size
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const id of invited) {
    if (typeof id !== 'string' || !selected.has(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function isConfirmedInviteRejection(status: number, code: string): boolean {
  return (
    (status === 403 && code === 'FORBIDDEN') ||
    (status === 404 && code === 'EVENT_NOT_FOUND') ||
    ((status === 400 || status === 422) && code === 'VALIDATION_FAILED')
  );
}
