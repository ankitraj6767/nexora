// Container HEALTHCHECK for the Next.js images (Dockerfile.next). Runs under the image's own node,
// because the distroless runtime has no shell and no curl.
//
// Liveness, not readiness: it asks "is the Node server answering?", not "can it reach the API?".
// /favicon.ico is excluded from every app's middleware matcher and renders nothing that calls the
// API, so an API outage cannot mark every web container unhealthy and get them all restarted at once.
// Any status below 500 — including the 404 an app without a favicon returns — means the server is up.
const port = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;

try {
  const response = await fetch(`http://127.0.0.1:${port}/favicon.ico`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(3000),
  });
  process.exit(response.status < 500 ? 0 : 1);
} catch {
  process.exit(1);
}
