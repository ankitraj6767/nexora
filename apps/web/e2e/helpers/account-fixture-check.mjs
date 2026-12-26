import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearSyntheticFixtureRateLimits,
  fixtureRateLimitKeys,
  syntheticFixtureTarget,
  uniqueAccount,
} from './account.ts';

test('registration fixture keeps valid handles and the complete random suffix', () => {
  const accounts = Array.from({ length: 64 }, () => uniqueAccount('e2esearchlink'));
  assert.equal(new Set(accounts.map((account) => account.handle)).size, accounts.length);
  for (const account of accounts) {
    assert.match(account.handle, /^[a-z0-9]{3,24}$/);
    assert.match(account.handle, /^e2esearchlin[a-f0-9]{12}$/);
    assert.equal(account.email, account.handle + '@nexora.test');
  }
  assert.throws(() => uniqueAccount('Upper case'), /prefix/);
});

test('synthetic mutation target accepts only the documented local development origin and Redis port', () => {
  assert.deepEqual(syntheticFixtureTarget({}), { host: 'localhost', port: '56379' });
  assert.deepEqual(
    syntheticFixtureTarget({
      NEXORA_API_URL: 'http://127.0.0.1:8080',
      NEXORA_REDIS_HOST: '127.0.0.1',
    }),
    { host: '127.0.0.1', port: '56379' },
  );
  for (const env of [
    { PLAYWRIGHT_BASE_URL: 'https://example.invalid' },
    { NEXORA_API_URL: 'https://example.invalid' },
    { NEXORA_API_URL: 'http://localhost:8080/other' },
    { NEXORA_API_URL: 'http://localhost:8080?value=x' },
    { NEXORA_REDIS_HOST: 'example.invalid' },
    { NEXORA_REDIS_PORT: '6379' },
    { NEXORA_REDIS_PORT: 'not-a-port' },
    { NEXORA_MAILPIT_URL: 'https://example.invalid' },
    { NEXORA_MOCK_PUSH_URL: 'https://example.invalid' },
  ]) {
    assert.throws(() => syntheticFixtureTarget(env), /synthetic account fixtures/i);
  }
  assert.throws(() => syntheticFixtureTarget({}, 'http://127.0.0.1:8080'), /isolated loopback/);
});

const ciFixture = {
  GITHUB_ACTIONS: 'true',
  NEXORA_API_URL: 'http://localhost:8080',
  NEXORA_REDIS_HOST: 'localhost',
  NEXORA_REDIS_PORT: '6379',
  NEXORA_REDIS_CONTAINER: 'a'.repeat(64),
  SPRING_DATASOURCE_URL: 'jdbc:postgresql://localhost:5432/nexora',
  SPRING_DATASOURCE_USERNAME: 'nexora',
  SPRING_DATASOURCE_PASSWORD: 'nexora_ci_only',
};

test('hosted synthetic mutation requires exact job service metadata', () => {
  assert.deepEqual(syntheticFixtureTarget(ciFixture), { host: 'localhost', port: '6379' });
  for (const changed of [
    { NEXORA_REDIS_CONTAINER: '' },
    { SPRING_DATASOURCE_URL: 'jdbc:postgresql://example.invalid/nexora' },
    { SPRING_DATASOURCE_USERNAME: 'other' },
    { SPRING_DATASOURCE_PASSWORD: '' },
    { NEXORA_REDIS_PORT: '56379' },
  ]) {
    assert.throws(
      () => syntheticFixtureTarget({ ...ciFixture, ...changed }),
      /disposable GitHub service/,
    );
  }
});

test('wrong fixture target fails before any mocked command is invoked', () => {
  let calls = 0;
  assert.throws(() =>
    clearSyntheticFixtureRateLimits(
      { ...ciFixture, NEXORA_REDIS_CONTAINER: '' },
      ciFixture.NEXORA_API_URL,
      () => {
        calls++;
        return '';
      },
    ),
  );
  assert.equal(calls, 0);
});

test('scan validation accepts only complete bounded unique limiter keys', () => {
  assert.deepEqual(fixtureRateLimitKeys(''), []);
  assert.deepEqual(fixtureRateLimitKeys('nexora:v1:rl:a\nnexora:v1:rl:b\nnexora:v1:rl:a\n'), [
    'nexora:v1:rl:a',
    'nexora:v1:rl:b',
  ]);
  for (const raw of [
    'nexora:v1:rl:a\nother:key\n',
    'nexora:v1:rl:\n',
    'nexora:v1:rl:a b\n',
    'nexora:v1:rl:' + 'a'.repeat(1024),
    Array.from({ length: 10_001 }, (_, i) => 'nexora:v1:rl:' + i).join('\n'),
  ])
    assert.throws(() => fixtureRateLimitKeys(raw), /invalid fixture key/);
});

test('rate-limit clearing scans then deletes only validated keys in bounded argument vectors', () => {
  const keys = Array.from({ length: 205 }, (_, i) => 'nexora:v1:rl:' + i);
  const calls = [];
  clearSyntheticFixtureRateLimits(ciFixture, ciFixture.NEXORA_API_URL, (args, timeout, read) => {
    assert.ok(timeout > 0 && timeout <= 10_000);
    calls.push({ args, read });
    return read ? keys.join('\n') + '\n' : '';
  });
  const base = ['-h', 'localhost', '-p', '6379'];
  assert.deepEqual(calls[0], {
    args: [...base, '--raw', '--scan', '--pattern', 'nexora:v1:rl:*'],
    read: true,
  });
  assert.deepEqual(
    calls.slice(1).map((call) => call.args.length - base.length - 1),
    [100, 100, 5],
  );
  assert.deepEqual(
    calls.slice(1).flatMap((call) => {
      assert.deepEqual(call.args.slice(0, 5), [...base, 'del']);
      assert.equal(call.read, false);
      return call.args.slice(5);
    }),
    keys,
  );
});

test('an invalid scan returns no delete command and unreachable Redis stays best effort', () => {
  let calls = 0;
  assert.throws(
    () =>
      clearSyntheticFixtureRateLimits({}, 'http://localhost:8080', () => {
        calls++;
        return 'nexora:v1:rl:a\nother:key\n';
      }),
    /invalid fixture key/,
  );
  assert.equal(calls, 1);
  calls = 0;
  clearSyntheticFixtureRateLimits({}, 'http://localhost:8080', () => {
    calls++;
    throw new Error('mock unavailable');
  });
  assert.equal(calls, 1);
});
