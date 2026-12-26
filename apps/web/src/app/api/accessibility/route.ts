import type { NextRequest } from 'next/server';
import {
  CONTRAST_CHOICES,
  CONTRAST_COOKIE,
  MOTION_CHOICES,
  MOTION_COOKIE,
  TEXT_SIZE_CHOICES,
  TEXT_SIZE_COOKIE,
} from '@/lib/accessibility';
import { devicePreferencePost } from '@/lib/device-preference-route';

const preferences = {
  motion: { cookie: MOTION_COOKIE, choices: MOTION_CHOICES, fallback: 'system' },
  textSize: { cookie: TEXT_SIZE_COOKIE, choices: TEXT_SIZE_CHOICES, fallback: 'default' },
  contrast: { cookie: CONTRAST_COOKIE, choices: CONTRAST_CHOICES, fallback: 'system' },
} as const;

/** Existing independent accessibility choices use the same exact device-local receipt. */
export function POST(request: NextRequest): Promise<Response> {
  return devicePreferencePost(request, preferences);
}
