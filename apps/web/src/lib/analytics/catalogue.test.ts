import { describe, expect, it } from 'vitest';
import {
  EVENT_BUCKET,
  isEventName,
  isUuid,
  mayCollect,
  sourceFromPath,
  uuidv7,
  type AnalyticsEventName,
} from './catalogue';

const adult = { minor: false, globalPrivacyControl: false };

describe('mayCollect', () => {
  it('sends nothing at all on a denial, strictly-necessary events included', () => {
    expect(mayCollect('login_completed', 'denied', adult)).toBe(false);
    expect(mayCollect('post_opened', 'denied', adult)).toBe(false);
  });

  it('lets only the strictly-necessary bucket through without a recorded decision', () => {
    expect(mayCollect('registration_started', 'unknown', adult)).toBe(true);
    expect(mayCollect('post_opened', 'unknown', adult)).toBe(false);
  });

  it('needs a grant for a consent-gated event', () => {
    expect(mayCollect('post_opened', 'granted', adult)).toBe(true);
  });

  it('honours Global Privacy Control over a grant, but not for strictly-necessary events', () => {
    const gpc = { minor: false, globalPrivacyControl: true };
    expect(mayCollect('post_opened', 'granted', gpc)).toBe(false);
    expect(mayCollect('app_opened', 'granted', gpc)).toBe(true);
  });

  it('limits a consenting minor to the eligible subset', () => {
    const minor = { minor: true, globalPrivacyControl: false };
    expect(mayCollect('onboarding_completed', 'granted', minor)).toBe(true);
    expect(mayCollect('session_started', 'granted', minor)).toBe(true);
    expect(mayCollect('session_ended', 'granted', minor)).toBe(true);
    expect(mayCollect('session_ended', 'unknown', minor)).toBe(false);
    expect(mayCollect('session_ended', 'granted', { ...minor, globalPrivacyControl: true })).toBe(
      false,
    );
    expect(mayCollect('post_impression', 'granted', minor)).toBe(false);
    expect(mayCollect('search_performed', 'granted', minor)).toBe(false);
  });

  it('treats every N-bucket event the same way', () => {
    const necessary = (Object.keys(EVENT_BUCKET) as AnalyticsEventName[]).filter(
      (name) => EVENT_BUCKET[name] === 'N',
    );
    expect(necessary.sort()).toEqual([
      'app_opened',
      'login_completed',
      'registration_completed',
      'registration_started',
    ]);
    for (const name of necessary) {
      expect(mayCollect(name, 'unknown', { minor: true, globalPrivacyControl: true })).toBe(true);
    }
  });
});

describe('isEventName', () => {
  it('accepts registered names only, never inherited properties', () => {
    expect(isEventName('post_opened')).toBe(true);
    expect(isEventName('made_up')).toBe(false);
    expect(isEventName('toString')).toBe(false);
    expect(isEventName(7)).toBe(false);
  });
});

describe('uuidv7', () => {
  it('produces a version-7, RFC 9562 variant UUID', () => {
    const id = uuidv7();
    expect(isUuid(id)).toBe(true);
    expect(id[14]).toBe('7');
    expect(['8', '9', 'a', 'b']).toContain(id[19]);
  });

  it('encodes the timestamp in the first 48 bits, so ids sort by creation time', () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
    const id = uuidv7(at);
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(at);
    expect(uuidv7(at) < uuidv7(at + 1)).toBe(true);
  });

  it('does not repeat', () => {
    const ids = new Set(Array.from({ length: 200 }, () => uuidv7(1_700_000_000_000)));
    expect(ids.size).toBe(200);
  });
});

describe('sourceFromPath', () => {
  it.each([
    [null, 'link'],
    ['/feed', 'feed'],
    ['/feed/following', 'feed'],
    ['/u/nina', 'profile'],
    ['/p/123', 'post'],
    ['/c/cyclists', 'community'],
    ['/communities', 'community'],
    ['/settings', 'other'],
  ] as const)('%s → %s', (path, source) => {
    expect(sourceFromPath(path)).toBe(source);
  });
});
