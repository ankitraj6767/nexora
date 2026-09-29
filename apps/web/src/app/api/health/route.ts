/**
 * `GET /api/health` — the connectivity probe behind the offline banner (`app/_connectivity`).
 *
 * Answers `204` with no body and no upstream call: the question the browser is asking is "can I reach this site at
 * all", which `navigator.onLine` cannot answer behind a captive portal or a dead uplink. Deliberately not a proxy for
 * the API's health — that is the load balancer's job (`/actuator/health/readiness`), and a probe that fanned out to
 * the API from every open tab would turn one outage into a thundering herd. No authentication and nothing about the
 * caller or the deployment in the response, so it is safe to be anonymous.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
