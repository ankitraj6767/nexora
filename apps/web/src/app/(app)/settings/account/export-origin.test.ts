import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isArchiveUrl } from './export-url';
beforeEach(() => {
  vi.stubEnv('NEXORA_API_URL', 'https://api.fixture.invalid');
  vi.stubEnv('NEXORA_WEB_ORIGIN', '');
  vi.stubEnv('NEXORA_EXPORT_DOWNLOAD_ORIGIN', '');
  vi.stubEnv('NEXORA_S3_BUCKET_EXPORTS', 'fixture-exports');
  vi.stubEnv('NEXORA_S3_REGION', 'ap-south-1');
});
afterEach(() => vi.unstubAllEnvs());
it('allows only exact configured HTTPS origin, not lookalikes, credentials or wrong scheme', () => {
  vi.stubEnv('NEXORA_EXPORT_DOWNLOAD_ORIGIN', 'https://exports.fixture.invalid');
  expect(isArchiveUrl('https://exports.fixture.invalid/fixture.zip?synthetic=1')).toBe(true);
  for (const url of [
    'https://exports.fixture.invalid.attacker.invalid/fixture.zip',
    'https://unrelated.fixture.invalid/fixture.zip',
    'https://user@exports.fixture.invalid/fixture.zip',
    'http://exports.fixture.invalid/fixture.zip',
    'https://exports.fixture.invalid/fixture.zip#fragment',
    'https://exports.fixture.invalid:444/fixture.zip',
    'javascript:void(0)',
  ])
    expect(isArchiveUrl(url)).toBe(false);
});
it('matches expected AWS virtual-host/path-style bucket, not unrelated storage', () => {
  expect(
    isArchiveUrl('https://fixture-exports.s3.ap-south-1.amazonaws.com/fixture.zip?synthetic=1'),
  ).toBe(true);
  expect(
    isArchiveUrl('https://s3.ap-south-1.amazonaws.com/fixture-exports/fixture.zip?synthetic=1'),
  ).toBe(true);
  expect(isArchiveUrl('https://other.s3.ap-south-1.amazonaws.com/fixture.zip')).toBe(false);
  expect(isArchiveUrl('https://s3.ap-south-1.amazonaws.com/other/fixture.zip')).toBe(false);
  expect(
    isArchiveUrl('https://fixture-exports.s3.ap-south-1.amazonaws.com.attacker.invalid/x'),
  ).toBe(false);
});
it('loopback HTTP only for selected local API and known local storage origin', () => {
  expect(isArchiveUrl('http://localhost:9000/fixture.zip')).toBe(false);
  vi.stubEnv('NEXORA_API_URL', 'http://127.0.0.1:8080');
  expect(isArchiveUrl('http://localhost:9000/fixture.zip')).toBe(true);
  expect(isArchiveUrl('http://localhost:7777/fixture.zip')).toBe(false);
  vi.stubEnv('NEXORA_EXPORT_DOWNLOAD_ORIGIN', 'http://127.0.0.1:7777');
  expect(isArchiveUrl('http://127.0.0.1:7777/fixture.zip')).toBe(true);
  expect(isArchiveUrl('http://other.fixture.invalid/fixture.zip')).toBe(false);
  vi.stubEnv('NEXORA_WEB_ORIGIN', 'https://web.fixture.invalid');
  expect(isArchiveUrl('http://127.0.0.1:7777/fixture.zip')).toBe(false);
  vi.stubEnv('NEXORA_WEB_ORIGIN', 'http://localhost:3000');
  vi.stubEnv('NEXORA_API_URL', 'http://api:8080');
  expect(isArchiveUrl('http://127.0.0.1:7777/fixture.zip')).toBe(true);
  vi.stubEnv('NEXORA_WEB_ORIGIN', 'not an origin');
  expect(isArchiveUrl('http://127.0.0.1:7777/fixture.zip')).toBe(false);
});
