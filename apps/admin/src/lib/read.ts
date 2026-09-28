import { redirect } from 'next/navigation';
import { api, ApiError } from './api';

/**
 * A panel read with every outcome kept distinct: data, refused, not found, or failed.
 *
 * `apiOrForbidden` returns null on a `403` and throws on anything else, which is right for the screens
 * that predate this and wrong for the operations screens: a `400` on a filter somebody typed into the URL
 * (an unknown status, a malformed id) is a normal answer there, and it must render as an error state in
 * the panel rather than as the framework's error page. A `401` still goes to sign-in.
 */
export type Read<T> =
  | { status: 'ok'; data: T }
  | { status: 'forbidden' }
  | { status: 'not-found' }
  | { status: 'error'; message: string; requestId?: string };

export async function read<T>(path: string): Promise<Read<T>> {
  try {
    return { status: 'ok', data: await api<T>(path) };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) {
        redirect('/login');
      }
      if (error.isForbidden) {
        return { status: 'forbidden' };
      }
      if (error.status === 404) {
        return { status: 'not-found' };
      }
      const detail = error.fieldErrors.map((field) => field.message).join(' ');
      return {
        status: 'error',
        message: detail ? `${error.message} ${detail}` : error.message,
        requestId: error.requestId,
      };
    }
    return { status: 'error', message: 'We could not reach the API. Try again.' };
  }
}

/** Builds a query string from the values that are set, so an empty filter is not sent as `status=`. */
export function queryOf(values: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') {
      search.set(key, value);
    }
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** A single search-param value, whatever Next handed over. */
export function param(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first === '' ? undefined : first;
}
