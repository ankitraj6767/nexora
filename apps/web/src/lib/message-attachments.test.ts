import { describe, expect, it } from 'vitest';
import { messageAttachmentSlots } from './message-attachments';

describe('messageAttachmentSlots (mirroring AttachmentLimits.maxPerMessage)', () => {
  it('uses the configured limit', () => {
    expect(messageAttachmentSlots(4)).toBe(4);
    expect(messageAttachmentSlots(10)).toBe(10);
  });

  it('never exceeds the server ceiling of ten', () => {
    expect(messageAttachmentSlots(50)).toBe(10);
  });

  it('falls back to one slot without a usable config', () => {
    expect(messageAttachmentSlots(undefined)).toBe(1);
    expect(messageAttachmentSlots(null)).toBe(1);
    expect(messageAttachmentSlots(0)).toBe(1);
    expect(messageAttachmentSlots(Number.NaN)).toBe(1);
  });
});
