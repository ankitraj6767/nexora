import { cpSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fromWeb = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const standalone = '../.next/standalone/apps/web/';

if (
  !existsSync(fromWeb(standalone + 'server.js')) ||
  !statSync(fromWeb(standalone + 'server.js')).isFile()
) {
  throw new Error('Build the web app before preparing the Playwright standalone server.');
}

// Match the production image: Next traces the server but does not copy browser assets.
for (const [source, target] of [
  ['../.next/static/', '.next/static/'],
  ['../public/', 'public/'],
]) {
  const destination = fromWeb(standalone + target);
  mkdirSync(destination, { recursive: true });
  if (target === 'public/' && !existsSync(fromWeb(source))) continue;
  cpSync(fromWeb(source), destination, { recursive: true });
}
