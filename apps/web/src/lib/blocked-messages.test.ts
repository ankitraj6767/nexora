import { describe, expect, it } from 'vitest';
import { blockedRevealKey, collapsesAsBlocked } from './blocked-messages';

const base = {
  senderId: 'sender',
  deletedForEveryone: false,
  kind: 'TEXT' as const,
  fromBlockedAccount: true,
};

describe('blocked-sender collapse', () => {
  it('collapses a message from an account the viewer blocked', () => {
    expect(collapsesAsBlocked(base, 'viewer')).toBe(true);
  });

  it('does not collapse ordinary messages, or an older server that omits the flag', () => {
    expect(collapsesAsBlocked({ ...base, fromBlockedAccount: false }, 'viewer')).toBe(false);
    expect(collapsesAsBlocked({ ...base, fromBlockedAccount: undefined }, 'viewer')).toBe(false);
  });

  it('never collapses the viewer’s own message, a tombstone or a system line', () => {
    expect(collapsesAsBlocked(base, 'sender')).toBe(false);
    expect(collapsesAsBlocked({ ...base, deletedForEveryone: true }, 'viewer')).toBe(false);
    expect(collapsesAsBlocked({ ...base, kind: 'SYSTEM' }, 'viewer')).toBe(false);
  });

  it('keys the session reveal per message', () => {
    expect(blockedRevealKey('m1')).not.toBe(blockedRevealKey('m2'));
  });
});
