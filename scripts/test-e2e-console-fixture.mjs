import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  consoleFixtureTarget,
  isLocalFixtureHttpOrigin,
  openConsoleFixture,
} from './e2e-console-fixture.ts';

const pg = 'a'.repeat(64);
const redis = 'b'.repeat(64);
const api = 'http://localhost:8080';
const user = '12345678-1234-1234-1234-123456789abc';
const ci = {
  GITHUB_ACTIONS: 'true',
  NEXORA_API_URL: api,
  NEXORA_PG_HOST: 'localhost',
  NEXORA_PG_PORT: '5432',
  NEXORA_PG_USER: 'nexora',
  NEXORA_PG_DB: 'nexora',
  NEXORA_PG_PASSWORD: 'nexora_ci_only',
  NEXORA_PG_CONTAINER: pg,
  NEXORA_REDIS_HOST: 'localhost',
  NEXORA_REDIS_PORT: '6379',
  NEXORA_REDIS_CONTAINER: redis,
  SPRING_DATASOURCE_URL: 'jdbc:postgresql://localhost:5432/nexora',
  SPRING_DATASOURCE_USERNAME: 'nexora',
  SPRING_DATASOURCE_PASSWORD: 'nexora_ci_only',
};

function mock({
  hosted = true,
  endpoint = 'unix:///var/run/docker.sock',
  wrong = '',
  keys = '',
} = {}) {
  const calls = [];
  function command(args, timeout) {
    assert.ok(timeout > 0 && timeout <= 20_000);
    calls.push(args);
    if (args[0] === 'context') {
      if (args[1] === 'show') return 'default';
      return endpoint;
    }
    assert.deepEqual(args.slice(0, 2), ['--host', endpoint]);
    if (args[2] === 'inspect') {
      const ref = args.at(-1);
      const isPg = ref === pg || ref === 'nexora-postgres';
      if (isPg)
        return [
          wrong === 'pg-id' ? redis : pg,
          '/nexora-postgres',
          'postgres',
          wrong === 'pg-map' ? '9999' : hosted ? '5432' : '55432',
        ].join('|');
      return [
        redis,
        '/nexora-redis',
        wrong === 'redis-label' ? 'other' : 'redis',
        wrong === 'redis-map' ? '9999' : hosted ? '6379' : '56379',
      ].join('|');
    }
    assert.equal(args[2], 'exec');
    assert.equal(args[3], '-i');
    if (args[5] === 'psql') {
      assert.equal(args[4], pg);
      if (args.at(-1) === "SELECT current_database() || ':' || current_user")
        return wrong === 'pg-proof' ? 'other:other' : 'nexora:nexora';
      return 'mock-row';
    }
    assert.equal(args[4], redis);
    assert.equal(args[5], 'redis-cli');
    assert.equal(args[6], '-e');
    if (args[7] === 'PING') return wrong === 'redis-proof' ? 'other' : 'PONG';
    if (args[7] === '--raw') return keys;
    if (args[7] === 'del') return '1';
    throw new Error('unexpected mock command');
  }
  return { calls, command };
}

test('local documented and exact hosted fixture metadata pass without making a connection', () => {
  assert.equal(consoleFixtureTarget({}).pgPort, '55432');
  assert.equal(consoleFixtureTarget({}).redisPort, '56379');
  assert.equal(consoleFixtureTarget(ci).pg, pg);
  assert.equal(consoleFixtureTarget(ci).redis, redis);
  assert.ok(isLocalFixtureHttpOrigin('http://localhost:8025'));
  assert.ok(!isLocalFixtureHttpOrigin('https://example.invalid'));
});

test('external or wrong fixture target is refused before any command', () => {
  for (const env of [
    { PLAYWRIGHT_BASE_URL: 'https://example.invalid' },
    { NEXORA_API_URL: 'https://example.invalid' },
    { NEXORA_PG_HOST: 'example.invalid' },
    { NEXORA_REDIS_HOST: 'example.invalid' },
    { NEXORA_PG_CONTAINER: 'another-service' },
    { NEXORA_REDIS_PORT: '6379' },
    { NEXORA_MAILPIT_URL: 'https://example.invalid' },
    { DOCKER_HOST: 'ssh://example.invalid' },
    { ...ci, NEXORA_PG_CONTAINER: '' },
    { ...ci, NEXORA_REDIS_CONTAINER: pg },
    { ...ci, SPRING_DATASOURCE_URL: 'jdbc:postgresql://example.invalid/nexora' },
  ]) {
    const fake = mock();
    assert.throws(() => openConsoleFixture(env, env.NEXORA_API_URL ?? api, fake.command));
    assert.equal(fake.calls.length, 0);
  }
});

test('remote Docker context endpoint is refused before service inspection', () => {
  const fake = mock({ endpoint: 'ssh://example.invalid' });
  assert.throws(() => openConsoleFixture(ci, api, fake.command), /local Unix/);
  assert.equal(fake.calls.length, 2);
});

test('wrong service identity or database proof fails closed before synthetic mutation', () => {
  for (const wrong of ['pg-id', 'pg-map', 'redis-map', 'pg-proof', 'redis-proof']) {
    const fake = mock({ wrong });
    assert.throws(() => openConsoleFixture(ci, api, fake.command));
    assert.ok(!fake.calls.some((args) => args.includes('del')));
  }
  const local = mock({ hosted: false, wrong: 'redis-label' });
  assert.throws(() => openConsoleFixture({}, api, local.command), /identity/);
  assert.ok(!local.calls.some((args) => args.includes('del')));
});

test('all test commands pin exact verified containers via the local Unix endpoint', () => {
  const fake = mock({ hosted: false, keys: 'nexora:v1:rl:a\n' });
  const target = openConsoleFixture({}, api, fake.command);
  assert.equal(target.sql('SELECT 1'), 'mock-row');
  target.clearRateLimits();
  target.clearPrincipal(user);
  const execs = fake.calls.filter((args) => args[2] === 'exec');
  assert.ok(
    execs.every((args) => args[0] === '--host' && args[1] === 'unix:///var/run/docker.sock'),
  );
  assert.ok(execs.filter((args) => args[5] === 'psql').every((args) => args[4] === pg));
  assert.ok(execs.filter((args) => args[5] === 'redis-cli').every((args) => args[4] === redis));
  assert.deepEqual(
    execs.filter((args) => args[7] === 'del').map((args) => args.slice(8)),
    [['nexora:v1:rl:a'], ['nexora:v1:principal:' + user]],
  );
});

test('invalid limiter scan cannot delete even one key and an invalid principal is rejected', () => {
  const fake = mock({ keys: 'nexora:v1:rl:a\nother:key\n' });
  const target = openConsoleFixture(ci, api, fake.command);
  assert.throws(() => target.clearRateLimits(), /invalid key/);
  assert.throws(() => target.clearPrincipal('not-an-account'), /exact account UUID/);
  assert.ok(!fake.calls.some((args) => args.includes('del')));
});

test('limiter removal batches are bounded and only complete keys are deleted', () => {
  const keys = Array.from({ length: 205 }, (_, i) => 'nexora:v1:rl:' + i);
  const fake = mock({ keys: keys.join('\n') + '\n' });
  const target = openConsoleFixture(ci, api, fake.command);
  target.clearRateLimits();
  const deletes = fake.calls.filter((args) => args[7] === 'del');
  assert.deepEqual(
    deletes.map((args) => args.length - 8),
    [100, 100, 5],
  );
  assert.deepEqual(
    deletes.flatMap((args) => args.slice(8)),
    keys,
  );
});

test('configuration changes after service identity proof cannot execute another command', () => {
  const env = { ...ci };
  const fake = mock();
  const target = openConsoleFixture(env, api, fake.command);
  const count = fake.calls.length;
  env.NEXORA_REDIS_CONTAINER = 'c'.repeat(64);
  assert.throws(() => target.clearRateLimits(), /target changed/);
  assert.equal(fake.calls.length, count);
});
