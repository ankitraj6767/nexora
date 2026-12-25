/** Signed, opaque cursor: never decode or reinterpret it in the web client. */
export function isNotificationCursor(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value);
}

export function notificationParams(tab: string, cursor?: unknown): URLSearchParams {
  const params = new URLSearchParams();
  if (['mentions', 'requests', 'security'].includes(tab)) params.set('tab', tab);
  if (isNotificationCursor(cursor)) params.set('cursor', cursor);
  return params;
}

export function notificationHref(tab: string, cursor?: unknown): string {
  const params = notificationParams(tab, cursor);
  return '/notifications' + (params.size ? `?${params}` : '');
}

export function isNotificationId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

/** Every receipt and its transport-failure fallback retain the authorized tab, opaque cursor, and row anchor. */
export function notificationReadHref(
  tab: string,
  cursor?: unknown,
  notificationId?: unknown,
  error?: '1' | 'all',
): string {
  const params = notificationParams(tab, cursor);
  if (error) params.set('readError', error);
  return (
    '/notifications' +
    (params.size ? `?${params}` : '') +
    (isNotificationId(notificationId) ? `#notification-description-${notificationId}` : '')
  );
}
