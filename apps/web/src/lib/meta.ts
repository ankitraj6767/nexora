import { api } from './api';
import type { FeelingOption, MetaConfig, CommentGifConfig } from './types';

/**
 * Static product catalogues from the anonymous meta endpoints, for server components.
 *
 * Both are anonymous, contain no user data, and change only with a deploy or a config change, so they are read
 * with Next's cache. Each fails soft: a composer without a feeling picker is still a composer.
 */

/** `GET /api/v1/meta/feelings`, in picker order. Empty when unavailable. */
export async function getFeelings(): Promise<FeelingOption[]> {
  try {
    const feelings = await api<FeelingOption[]>('/api/v1/meta/feelings', {
      anonymous: true,
      cache: 'force-cache',
    });
    return [...feelings].sort((a, b) => a.sortOrder - b.sortOrder);
  } catch {
    return [];
  }
}

/** `GET /api/v1/meta/config`, or null when unavailable. */
export async function getMetaConfig(): Promise<MetaConfig | null> {
  return api<MetaConfig>('/api/v1/meta/config', { anonymous: true, cache: 'force-cache' }).catch(
    () => null,
  );
}

/** This limit can be changed at runtime. A failed or malformed read offers no edit control;
 * the backend still enforces the actual window on every mutation. */
export async function getCommentEditWindow(): Promise<number | undefined> {
  try {
    const value = await api<MetaConfig>('/api/v1/meta/config', {
      anonymous: true,
      cache: 'no-store',
      expectedStatus: 200,
      rejectRedirect: true,
    });
    const seconds = value?.commentEditWindowSeconds;
    return typeof seconds === 'number' &&
      Number.isSafeInteger(seconds) &&
      seconds > 0 &&
      Number.isSafeInteger(seconds * 1000)
      ? seconds
      : undefined;
  } catch {
    return undefined;
  }
}

/** The default-off GIF comment flag must be a fresh exact Boolean, never cached or inferred. */
export async function getCommentGifConfig(): Promise<CommentGifConfig | null> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', {
      anonymous: true,
      cache: 'no-store',
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return config?.capabilities?.gifComments === true
      ? {
          searchEnabled: config.capabilities.gifSearch === true,
          provider: typeof config.gifProvider === 'string' ? config.gifProvider : null,
        }
      : null;
  } catch {
    return null;
  }
}
