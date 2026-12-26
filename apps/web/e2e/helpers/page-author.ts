import { execFileSync } from 'node:child_process';
import { API_URL, createVerifiedAccount } from './account';
import { tokenFor, userIdFor } from './graph';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Only the real disposable hosted browser service supports the role seed for these two tests.
 * Never run this fixture against a deployed site or an ordinary local/production database.
 */
export function usesDisposablePageAuthorFixture(): boolean {
  return process.env.GITHUB_ACTIONS === 'true' && !process.env.PLAYWRIGHT_BASE_URL;
}

function serviceContainer(): string {
  const container = process.env.NEXORA_PG_CONTAINER;
  if (
    !usesDisposablePageAuthorFixture() ||
    API_URL !== 'http://localhost:8080' ||
    process.env.SPRING_DATASOURCE_URL !== 'jdbc:postgresql://localhost:5432/nexora' ||
    process.env.SPRING_DATASOURCE_USERNAME !== 'nexora' ||
    process.env.SPRING_DATASOURCE_PASSWORD !== 'nexora_ci_only' ||
    process.env.NEXORA_REDIS_HOST !== 'localhost' ||
    process.env.NEXORA_REDIS_PORT !== '6379' ||
    !container ||
    !/^[a-f0-9]{64}$/.test(container)
  )
    throw new Error('Page author fixture requires the isolated GitHub Actions browser service');
  const mapped = execFileSync(
    'docker',
    [
      'inspect',
      '--format',
      '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
      container,
    ],
    { encoding: 'utf8', timeout: 10_000 },
  ).trim();
  const identity = execFileSync(
    'docker',
    [
      'exec',
      container,
      'psql',
      '-U',
      'nexora',
      '-d',
      'nexora',
      '-XAtq',
      '-c',
      "SELECT current_database() || ':' || current_user",
    ],
    { encoding: 'utf8', timeout: 10_000 },
  ).trim();
  if (mapped !== '5432' || identity !== 'nexora:nexora')
    throw new Error('Page author fixture database identity did not match');
  return container;
}

/** Creator Studio already seeds CREATOR on its own disposable accounts. Do the equivalent only for
 * a freshly created web probe, not an arbitrary user or role. Keep page creation permission intact.
 */
export async function createVerifiedPageAuthor(prefix: 'e2epageedit' | 'e2elifepage') {
  const container = serviceContainer(); // fail before creating any fixture on the wrong target
  const account = await createVerifiedAccount(prefix);
  const initialToken = await tokenFor(account);
  const userId = await userIdFor(initialToken);
  if (
    !UUID.test(userId) ||
    !/^[a-z0-9]{1,24}$/.test(account.handle) ||
    !account.handle.startsWith(prefix)
  ) {
    throw new Error('Page author fixture identity was not the fresh synthetic probe');
  }
  const inserted = execFileSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-U',
      'nexora',
      '-d',
      'nexora',
      '-XAtq',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      `INSERT INTO identity_user_role (id,user_id,role,granted_by,granted_at)
      SELECT gen_random_uuid(),u.id,'CREATOR',u.id,now()
      FROM identity_user u
      WHERE u.id='${userId}' AND u.handle='${account.handle}' AND NOT u.is_staff
        AND u.created_at > now() - interval '10 minutes'
      RETURNING user_id`,
    ],
    { encoding: 'utf8', timeout: 15_000 },
  ).trim();
  if (inserted !== userId)
    throw new Error('Expected exactly the fresh synthetic page author role row');
  // PrincipalLoaderImpl invalidates this single account key; never sweep another account's cache.
  execFileSync(
    'redis-cli',
    ['-h', 'localhost', '-p', '6379', 'DEL', `nexora:v1:principal:${userId}`],
    {
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
  const token = await tokenFor(account);
  if ((await userIdFor(token)) !== userId)
    throw new Error('Fresh authorized page author identity changed');
  return { account, token };
}
