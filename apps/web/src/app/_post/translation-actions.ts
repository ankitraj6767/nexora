'use server';

import { api, ApiError } from '@/lib/api';
import type { TranslationView } from '@/lib/types';
import { getT } from '@/i18n/server';
import type { ActionResult } from '../(app)/actions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * "See translation": `POST /api/v1/translations` for a post or comment the viewer can read.
 *
 * The target language is left to the server, which uses the viewer's first content language and then their app
 * language — the same order this client used to decide the control was worth showing. A result, not a throw, so a
 * rate limit or a provider outage is a retry line under the text rather than an error page.
 */
export async function translateContent(
  targetType: 'POST' | 'COMMENT',
  targetId: string,
): Promise<ActionResult & { translation?: TranslationView }> {
  const t = await getT();
  if ((targetType !== 'POST' && targetType !== 'COMMENT') || !UUID.test(targetId)) {
    return { ok: false, error: t('translation.failed') };
  }
  try {
    const translation = await api<TranslationView>('/api/v1/translations', {
      method: 'POST',
      body: { targetType, targetId },
    });
    return { ok: true, translation };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: t('translation.failed') };
  }
}
