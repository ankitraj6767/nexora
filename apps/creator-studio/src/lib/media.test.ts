import { describe, expect, it } from 'vitest';
import { formatBytes, kindLabel, pickRendition, statusOf, thumbnailOf } from './media';

const media = {
  renditions: [
    { variant: 'MEDIUM', url: 'https://cdn.example/medium', width: 1080, height: 720 },
    { variant: 'POSTER', url: 'https://cdn.example/poster', width: 640, height: 360 },
    { variant: 'SMALL', url: '', width: 320, height: 240 },
  ],
};

describe('pickRendition', () => {
  it('returns the first preferred variant present, with its dimensions', () => {
    expect(pickRendition(media, ['POSTER', 'MEDIUM'])).toEqual({
      url: 'https://cdn.example/poster',
      width: 640,
      height: 360,
    });
    expect(pickRendition(media, ['MEDIUM', 'POSTER'])?.url).toBe('https://cdn.example/medium');
  });
  it('skips a variant without a usable URL', () => {
    expect(pickRendition(media, ['SMALL', 'MEDIUM'])?.url).toBe('https://cdn.example/medium');
  });
  it('is null when nothing matches or there is no media', () => {
    expect(pickRendition(media, ['THUMB'])).toBeNull();
    expect(pickRendition(media, [])).toBeNull();
    expect(pickRendition({}, ['MEDIUM'])).toBeNull();
    expect(pickRendition(null, ['MEDIUM'])).toBeNull();
    expect(pickRendition(undefined, ['MEDIUM'])).toBeNull();
  });
});

describe('thumbnailOf', () => {
  it('prefers THUMB, then SMALL, then POSTER, then MEDIUM', () => {
    expect(thumbnailOf(media)?.url).toBe('https://cdn.example/poster');
    expect(
      thumbnailOf({
        renditions: [
          { variant: 'MEDIUM', url: 'm' },
          { variant: 'SMALL', url: 's' },
          { variant: 'THUMB', url: 't' },
        ],
      })?.url,
    ).toBe('t');
    expect(thumbnailOf({ renditions: [{ variant: 'MEDIUM', url: 'm' }] })?.url).toBe('m');
    expect(thumbnailOf({ renditions: [{ variant: 'LARGE', url: 'l' }] })).toBeNull();
  });
});

describe('formatBytes', () => {
  it('uses bytes below 1 KiB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
  });
  it('uses whole KB below 1 MiB', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('2 KB');
    expect(formatBytes(1024 * 1024 - 1)).toBe('1024 KB');
  });
  it('uses one decimal from MB up', () => {
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(5.25 * 1024 * 1024)).toBe('5.3 MB');
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1.0 GB');
    expect(formatBytes(3 * 1024 ** 4)).toBe('3072.0 GB');
  });
  it('falls back to a dash for negative, non-finite or missing input', () => {
    for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
      expect(formatBytes(value), String(value)).toBe('—');
    }
  });
});

describe('kindLabel', () => {
  it('names each known media kind', () => {
    expect(kindLabel('IMAGE')).toBe('Image');
    expect(kindLabel('VIDEO')).toBe('Video');
    expect(kindLabel('GIF')).toBe('GIF');
    expect(kindLabel('AUDIO')).toBe('Voice note');
    expect(kindLabel('DOCUMENT')).toBe('Document');
  });
  it('passes an unknown kind through unchanged', () => {
    expect(kindLabel('HOLOGRAM')).toBe('HOLOGRAM');
  });
});

describe('statusOf', () => {
  it('labels each processing status with its pill', () => {
    expect(statusOf('READY')).toEqual({ label: 'Ready', pill: 'nx-pill-success' });
    expect(statusOf('PENDING')).toEqual({ label: 'Waiting for upload', pill: 'nx-pill-neutral' });
    expect(statusOf('UPLOADED')).toEqual({ label: 'Processing', pill: 'nx-pill-neutral' });
    expect(statusOf('PROCESSING')).toEqual({ label: 'Processing', pill: 'nx-pill-neutral' });
    expect(statusOf('FAILED')).toEqual({ label: 'Processing failed', pill: 'nx-pill-warning' });
    expect(statusOf('REJECTED')).toEqual({ label: 'Rejected', pill: 'nx-pill-warning' });
  });
  it('passes an unknown status through with a neutral pill', () => {
    expect(statusOf('QUARANTINED')).toEqual({ label: 'QUARANTINED', pill: 'nx-pill-neutral' });
  });
});
