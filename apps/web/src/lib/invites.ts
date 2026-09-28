/**
 * Invite-link constants shared by the settings form, its Server Actions and the `/join` landing.
 *
 * The bounds mirror `socialgraph/domain/InviteService`: 1–1000 uses, and a lifetime between an hour and a
 * year. The expiry is offered as a few fixed choices rather than a date picker, all comfortably inside the
 * server's window, so the form cannot produce a value the API would refuse.
 */
export const INVITE_MAX_USES = 1000;

export const INVITE_EXPIRY_DAYS = [1, 7, 30, 90] as const;

export type InviteExpiryDays = (typeof INVITE_EXPIRY_DAYS)[number];

/** The landing route for a token. The only place the `/join` path is spelled. */
export function joinPath(token: string): string {
  return `/join/${encodeURIComponent(token)}`;
}
