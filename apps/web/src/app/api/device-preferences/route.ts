import type { NextRequest } from 'next/server';
import { THEME_COOKIE, THEMES } from '@/lib/theme';
import { DATA_SAVER_COOKIE, DATA_SAVER_CHOICES } from '@/lib/data-saver';
import { devicePreferencePost } from '@/lib/device-preference-route';

const preferences = {
  theme: { cookie: THEME_COOKIE, choices: THEMES, fallback: 'system' },
  dataSaver: { cookie: DATA_SAVER_COOKIE, choices: DATA_SAVER_CHOICES, fallback: 'system' },
} as const;

/** Device-only choices; no account record or credential is read/written. */
export function POST(request: NextRequest): Promise<Response> {
  return devicePreferencePost(request, preferences);
}
