import { execFileSync } from 'node:child_process';

/** The browser account fixtures may modify only the development or same-job disposable services. */
type ConsoleFixtureTarget = {
  hosted: boolean;
  pg: string;
  redis: string;
  pgPort: string;
  redisPort: string;
  dockerHost: string;
  dockerContext: string;
};

type DockerCommand = (args: string[], timeoutMs: number) => string;
const CONTAINER_ID = /^[a-f0-9]{64}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const RATE_LIMIT_PREFIX = 'nexora:v1:rl:';
const LOCAL_API = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):8080$/;
const LOOPBACK = ['localhost', '127.0.0.1', '::1'];
const LOCAL_SOCKET = /^unix:\/\/\/[^\s]+$/;

export function isLocalFixtureHttpOrigin(value: string): boolean {
  const match = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/.exec(value);
  return match?.[1] !== undefined && Number(match[1]) <= 65_535;
}

export function consoleFixtureTarget(
  env: NodeJS.ProcessEnv,
  actualApiUrl = env.NEXORA_API_URL ?? 'http://localhost:8080',
): ConsoleFixtureTarget {
  const hosted = env.GITHUB_ACTIONS === 'true';
  const pgHost = env.NEXORA_PG_HOST ?? 'localhost';
  const redisHost = env.NEXORA_REDIS_HOST ?? 'localhost';
  const pgPort = env.NEXORA_PG_PORT ?? env.POSTGRES_PORT ?? '55432';
  const redisPort = env.NEXORA_REDIS_PORT ?? '56379';
  const pg = env.NEXORA_PG_CONTAINER ?? 'nexora-postgres';
  const redis = env.NEXORA_REDIS_CONTAINER ?? 'nexora-redis';
  const dockerHost = env.DOCKER_HOST ?? '';
  const dockerContext = env.DOCKER_CONTEXT ?? '';
  const password = hosted ? 'nexora_ci_only' : 'nexora_local_only';
  if (
    env.PLAYWRIGHT_BASE_URL ||
    actualApiUrl !== (env.NEXORA_API_URL ?? 'http://localhost:8080') ||
    !LOCAL_API.test(actualApiUrl) ||
    !LOOPBACK.includes(pgHost) ||
    !LOOPBACK.includes(redisHost) ||
    (env.NEXORA_MAILPIT_URL !== undefined && !isLocalFixtureHttpOrigin(env.NEXORA_MAILPIT_URL)) ||
    (env.NEXORA_PG_USER ?? 'nexora') !== 'nexora' ||
    (env.NEXORA_PG_DB ?? 'nexora') !== 'nexora' ||
    (env.NEXORA_PG_PASSWORD ?? 'nexora_local_only') !== password ||
    (dockerHost && !LOCAL_SOCKET.test(dockerHost)) ||
    (dockerHost && dockerContext)
  ) {
    throw new Error('Console account fixtures require the disposable loopback test stack');
  }
  if (hosted) {
    if (
      actualApiUrl !== 'http://localhost:8080' ||
      pgHost !== 'localhost' ||
      redisHost !== 'localhost' ||
      pgPort !== '5432' ||
      redisPort !== '6379' ||
      !CONTAINER_ID.test(pg) ||
      !CONTAINER_ID.test(redis) ||
      pg === redis ||
      env.SPRING_DATASOURCE_URL !== 'jdbc:postgresql://localhost:5432/nexora' ||
      env.SPRING_DATASOURCE_USERNAME !== 'nexora' ||
      env.SPRING_DATASOURCE_PASSWORD !== password
    ) {
      throw new Error('Console account fixtures require the exact GitHub job service identity');
    }
  } else if (
    pgPort !== '55432' ||
    redisPort !== '56379' ||
    pg !== 'nexora-postgres' ||
    redis !== 'nexora-redis' ||
    (env.SPRING_DATASOURCE_URL !== undefined &&
      env.SPRING_DATASOURCE_URL !== 'jdbc:postgresql://localhost:55432/nexora') ||
    (env.SPRING_DATASOURCE_USERNAME !== undefined && env.SPRING_DATASOURCE_USERNAME !== 'nexora') ||
    (env.SPRING_DATASOURCE_PASSWORD !== undefined && env.SPRING_DATASOURCE_PASSWORD !== password)
  ) {
    throw new Error(
      'Console account fixtures require the documented local Compose development services',
    );
  }
  return { hosted, pg, redis, pgPort, redisPort, dockerHost, dockerContext };
}

function defaultDocker(args: string[], timeout: number): string {
  const env = { ...process.env };
  if (args[0] === '--host') {
    // All writes use the already verified local Unix endpoint, not a mutable context selection.
    delete env.DOCKER_CONTEXT;
    delete env.DOCKER_HOST;
  }
  return execFileSync('docker', args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
}

function limiterKeys(raw: string): string[] {
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (
    lines.length > 10_000 ||
    lines.some(
      (key) =>
        !key.startsWith(RATE_LIMIT_PREFIX) ||
        key.length <= RATE_LIMIT_PREFIX.length ||
        key.length > 1024 ||
        /\s/u.test(key) ||
        Array.from(key).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    )
  )
    throw new Error('Console fixture limiter scan returned an invalid key');
  return [...new Set(lines)];
}

/** Lazy per-worker client. Pin both container IDs and the local endpoint before any fixture write. */
export function openConsoleFixture(
  env: NodeJS.ProcessEnv,
  apiUrl: string,
  docker: DockerCommand = defaultDocker,
) {
  const target = consoleFixtureTarget(env, apiUrl);
  const fingerprint = JSON.stringify(target);
  const assertTarget = () => {
    if (JSON.stringify(consoleFixtureTarget(env, apiUrl)) !== fingerprint) {
      throw new Error('Console fixture target changed after verification');
    }
  };
  let endpoint = target.dockerHost;
  try {
    if (!endpoint) {
      const context = docker(['context', 'show'], 5_000).trim();
      if (
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(context) ||
        (target.dockerContext && context !== target.dockerContext)
      ) {
        throw new Error('unrecognized docker context');
      }
      endpoint = docker(
        ['context', 'inspect', context, '--format', '{{(index .Endpoints "docker").Host}}'],
        5_000,
      ).trim();
    }
  } catch {
    throw new Error('Console fixture could not verify the local Docker endpoint');
  }
  if (!LOCAL_SOCKET.test(endpoint))
    throw new Error('Console fixture requires a local Unix Docker endpoint');
  const local = (args: string[], timeout: number) => {
    assertTarget();
    return docker(['--host', endpoint, ...args], timeout);
  };
  const identify = (
    ref: string,
    service: 'postgres' | 'redis',
    containerPort: string,
    hostPort: string,
  ) => {
    const format =
      '{{.Id}}|{{.Name}}|{{index .Config.Labels "com.docker.compose.service"}}|{{(index (index .NetworkSettings.Ports "' +
      containerPort +
      '/tcp") 0).HostPort}}';
    let result: string;
    try {
      result = local(['inspect', '--format', format, ref], 10_000).trim();
    } catch {
      throw new Error('Console fixture could not verify its disposable service');
    }
    const parts = result.split('|');
    const [id, name, label, mapped] = parts;
    if (
      parts.length !== 4 ||
      !id ||
      !CONTAINER_ID.test(id) ||
      mapped !== hostPort ||
      (target.hosted ? id !== ref : name !== '/nexora-' + service || label !== service)
    ) {
      throw new Error('Console fixture disposable service identity did not match');
    }
    return id;
  };
  const pgId = identify(target.pg, 'postgres', '5432', target.pgPort);
  const redisId = identify(target.redis, 'redis', '6379', target.redisPort);
  if (pgId === redisId) throw new Error('Console fixture service identities must be distinct');
  const pg = (statement: string, timeout = 20_000) =>
    local(
      [
        'exec',
        '-i',
        pgId,
        'psql',
        '-X',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'nexora',
        '-d',
        'nexora',
        '-tAc',
        statement,
      ],
      timeout,
    ).trim();
  const redis = (args: string[], timeout = 10_000) =>
    local(['exec', '-i', redisId, 'redis-cli', '-e', ...args], timeout);
  try {
    if (
      pg("SELECT current_database() || ':' || current_user") !== 'nexora:nexora' ||
      redis(['PING']).trim() !== 'PONG'
    ) {
      throw new Error('wrong service');
    }
  } catch {
    throw new Error('Console fixture disposable PostgreSQL/Redis proof failed');
  }

  return {
    assertTarget,
    sql(statement: string): string {
      try {
        return pg(statement);
      } catch {
        throw new Error('Console fixture SQL failed in the verified disposable database');
      }
    },
    clearRateLimits(): void {
      assertTarget();
      const deadline = performance.now() + 10_000;
      let raw: string;
      try {
        raw = redis(['--raw', '--scan', '--pattern', RATE_LIMIT_PREFIX + '*']);
      } catch {
        return; // As before, an unavailable limiter is handled by actual API assertions.
      }
      const keys = limiterKeys(raw);
      for (let offset = 0; offset < keys.length; offset += 100) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) return;
        try {
          redis(['del', ...keys.slice(offset, offset + 100)], remaining);
        } catch {
          return;
        }
      }
    },
    clearPrincipal(userId: string): void {
      // The caller passes only its freshly registered synthetic account's UUID.
      if (!UUID.test(userId))
        throw new Error('Console fixture principal must be an exact account UUID');
      try {
        const removed = redis(['del', 'nexora:v1:principal:' + userId]).trim();
        if (removed !== '0' && removed !== '1') throw new Error('unexpected delete count');
      } catch {
        throw new Error('Console fixture could not invalidate its exact synthetic principal');
      }
    },
  };
}
