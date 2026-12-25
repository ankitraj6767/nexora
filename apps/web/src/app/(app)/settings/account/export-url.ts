/** Only configured private export origins, or the expected AWS S3 bucket endpoint, may receive navigation.
 * Server-side only. A custom storage origin must be configured explicitly; no credentials are involved.
 */
function loopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
function parseOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !['https:', 'http:'].includes(url.protocol)
    )
      return null;
    return url;
  } catch {
    return null;
  }
}
export function isArchiveUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim() || value.length > 16384) return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash || !['https:', 'http:'].includes(url.protocol))
      return false;
    const api = parseOrigin(process.env.NEXORA_API_URL ?? 'http://localhost:8080');
    const webSetting = process.env.NEXORA_WEB_ORIGIN;
    const web = parseOrigin(webSetting);
    if (webSetting && !web) return false;
    // An explicitly configured public web origin overrides an internal/loopback API.
    const localAddress = web ?? api;
    const local = !!localAddress && localAddress.protocol === 'http:' && loopback(localAddress);
    if (url.protocol === 'http:' && (!local || !loopback(url))) return false;
    const configured = process.env.NEXORA_EXPORT_DOWNLOAD_ORIGIN;
    if (configured) {
      const allowed = parseOrigin(configured);
      return !!allowed && allowed.pathname === '/' && url.origin === allowed.origin;
    }
    // The local object-store defaults and explicit local endpoint/CDN configuration only.
    if (local && loopback(url)) {
      const configuredLocal = [
        process.env.NEXORA_S3_ENDPOINT,
        process.env.NEXT_PUBLIC_CDN_BASE_URL,
        'http://localhost:9000',
        'http://127.0.0.1:9000',
      ].map(parseOrigin);
      return configuredLocal.some(
        (origin) => origin && loopback(origin) && origin.origin === url.origin,
      );
    }
    const bucket = process.env.NEXORA_S3_BUCKET_EXPORTS ?? 'nexora-exports';
    const region = process.env.NEXORA_S3_REGION ?? 'ap-south-1';
    if (
      url.protocol !== 'https:' ||
      url.port ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
      !/^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(region)
    )
      return false;
    // The SDK uses a regional virtual-host or path-style S3 endpoint; allow the global S3 endpoint
    // for the same bucket, but never another bucket or a lookalike domain.
    const endpoints = [
      's3.amazonaws.com',
      `s3.${region}.amazonaws.com`,
      `s3-${region}.amazonaws.com`,
    ];
    if (endpoints.some((endpoint) => url.hostname === bucket + '.' + endpoint))
      return url.pathname.length > 1;
    return endpoints.includes(url.hostname) && url.pathname.startsWith('/' + bucket + '/');
  } catch {
    return false;
  }
}
