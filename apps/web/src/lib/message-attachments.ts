/**
 * How many photos and GIFs one message may carry, from `MetaConfig.attachments.maxPerMessage`.
 *
 * The server's `AttachmentLimits` clamps the setting to 1–10 and rejects more with `TOO_MANY`; this mirrors that
 * so the composer refuses the extra attachment before uploading it. With no config (an older server, or the meta
 * read failed) one slot is offered, which every server accepts.
 */
export function messageAttachmentSlots(maxPerMessage: number | undefined | null): number {
  if (typeof maxPerMessage !== 'number' || !Number.isFinite(maxPerMessage) || maxPerMessage < 1) {
    return 1;
  }
  return Math.min(Math.floor(maxPerMessage), 10);
}
