import { NextRequest, NextResponse } from 'next/server';
import {
  CONTRAST_CHOICES,
  CONTRAST_COOKIE,
  MOTION_CHOICES,
  MOTION_COOKIE,
  TEXT_SIZE_CHOICES,
  TEXT_SIZE_COOKIE,
} from '@/lib/accessibility';
import { cookieSecure } from '@/lib/session';

const MAX_CHOICE_BYTES = 128;
const headers = { 'Cache-Control': 'private, no-store' };
const preferences = {
  motion: { cookie: MOTION_COOKIE, choices: MOTION_CHOICES, fallback: 'system' },
  textSize: { cookie: TEXT_SIZE_COOKIE, choices: TEXT_SIZE_CHOICES, fallback: 'default' },
  contrast: { cookie: CONTRAST_COOKIE, choices: CONTRAST_CHOICES, fallback: 'system' },
} as const;

async function readChoice(request: NextRequest): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const bytes = new Uint8Array(MAX_CHOICE_BYTES);
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.length > bytes.length - length) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, length);
      length += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function sameOrigin(request: NextRequest, secure: boolean): boolean {
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (
    (site && site !== 'same-origin') ||
    !origin ||
    !host ||
    !/^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?$/i.test(host)
  ) {
    return false;
  }

  // Standalone Next normalizes 127.0.0.1 to localhost in nextUrl. Deployment
  // preserves the public Host through HTTPS ingress; use the same trusted
  // runtime setting that governs the cookie's Secure flag for the scheme.
  // A caller's forwarded host or protocol cannot replace either value.
  try {
    return origin === new URL(`${secure ? 'https' : 'http'}://${host}`).origin;
  } catch {
    return false;
  }
}

/**
 * One same-origin device preference, acknowledged without a Server Action's layout/RSC round trip.
 * No account or credential is read or written. The signed-in settings page itself stays unchanged.
 */
export async function POST(request: NextRequest): Promise<Response> {
  const secure = cookieSecure();
  if (!sameOrigin(request, secure)) {
    return new Response(null, { status: 403, headers });
  }
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return new Response(null, { status: 415, headers });
  }

  const input = await readChoice(request);
  if (
    !input ||
    typeof input !== 'object' ||
    !('key' in input) ||
    !('value' in input) ||
    Object.keys(input).length !== 2 ||
    typeof input.key !== 'string' ||
    typeof input.value !== 'string' ||
    !Object.hasOwn(preferences, input.key)
  ) {
    return new Response(null, { status: 400, headers });
  }
  const { cookie, choices, fallback } = preferences[input.key as keyof typeof preferences];
  if (!(choices as readonly string[]).includes(input.value)) {
    return new Response(null, { status: 400, headers });
  }

  const response = new NextResponse(null, { status: 204, headers });
  if (input.value === fallback) {
    response.cookies.delete(cookie);
  } else {
    response.cookies.set(cookie, input.value, {
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 400,
      secure,
    });
  }
  return response;
}
