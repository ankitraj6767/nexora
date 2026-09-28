/**
 * Copy and helpers shared by the scheduling surfaces. Not a server-action module, so it may export values.
 */

/** Shown for a `403` on a scheduling write — the account lacks `posts:schedule:write:own`. */
export const SCHEDULE_FORBIDDEN =
  'Scheduling is available to creator and business accounts, and this account doesn’t currently have it (posts:schedule:write:own). You can still delete scheduled posts.';

/** `posts.scheduling.min-lead` / `max-lead` defaults. The server is authoritative and says so on refusal. */
export const SCHEDULE_MIN_LEAD_MINUTES = 5;
export const SCHEDULE_MAX_LEAD_DAYS = 90;

/** A `Date` as a `datetime-local` value in the browser's own zone. */
export function toLocalInput(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` value as an ISO instant. Only meaningful in the browser, which knows its zone. */
export function localToInstant(local: string): string {
  if (!local) {
    return '';
  }
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
