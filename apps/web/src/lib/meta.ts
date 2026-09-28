import { api } from './api';
import type { FeelingOption, MetaConfig } from './types';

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
