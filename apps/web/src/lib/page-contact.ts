import type { MessageKey } from '@/i18n/translate';
import type { PageCtaType } from './types';

/**
 * Client-side mirrors of `pages/domain/PageContactRules` and the call-to-action rules in `PageService`.
 *
 * The server is the authority and re-checks every one of these; they exist so a page admin hears about a bad
 * link or phone number beside the field before submitting, rather than as a round trip. Kept deliberately no
 * stricter than the server — a client that refused something the server accepts would be a fake limit.
 */

/** The fixed set the server accepts, in the order the edit form offers them. */
export const PAGE_CTA_TYPES: readonly PageCtaType[] = [
  'LEARN_MORE',
  'SHOP_NOW',
  'SIGN_UP',
  'CONTACT_US',
  'BOOK_NOW',
  'DOWNLOAD',
  'WATCH_VIDEO',
  'CALL',
  'EMAIL',
];

/** The button's label, per type — the same words on the public page and in the edit form. */
export const PAGE_CTA_LABELS: Record<PageCtaType, MessageKey> = {
  LEARN_MORE: 'pages.cta.LEARN_MORE',
  SHOP_NOW: 'pages.cta.SHOP_NOW',
  SIGN_UP: 'pages.cta.SIGN_UP',
  CONTACT_US: 'pages.cta.CONTACT_US',
  BOOK_NOW: 'pages.cta.BOOK_NOW',
  DOWNLOAD: 'pages.cta.DOWNLOAD',
  WATCH_VIDEO: 'pages.cta.WATCH_VIDEO',
  CALL: 'pages.cta.CALL',
  EMAIL: 'pages.cta.EMAIL',
};

export const PAGE_URL_MAX = 500;
export const PAGE_EMAIL_MAX = 320;
export const PAGE_PHONE_MAX = 20;
export const PAGE_ADDRESS_MAX = 300;

export function isPageCtaType(value: string | undefined | null): value is PageCtaType {
  return !!value && (PAGE_CTA_TYPES as readonly string[]).includes(value);
}

/** `CALL` and `EMAIL` use the page's contact details; every other type needs a link. */
export function ctaNeedsUrl(type: PageCtaType): boolean {
  return type !== 'CALL' && type !== 'EMAIL';
}

function absolute(raw: string, httpsOnly: boolean): boolean {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > PAGE_URL_MAX || /\s/.test(trimmed)) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  const scheme = url.protocol.toLowerCase();
  const allowed = httpsOnly ? scheme === 'https:' : scheme === 'https:' || scheme === 'http:';
  if (!allowed) {
    return false;
  }
  // A dotless host (localhost, an intranet name) is never the page's public site.
  if (!url.hostname.includes('.')) {
    return false;
  }
  // https://yourbank.example@evil.example/ — the credential-prefix disguise.
  if (url.username !== '' || url.password !== '' || /^[a-z]+:\/\/[^/]*@/i.test(trimmed)) {
    return false;
  }
  return true;
}

/** A call-to-action link: https only. */
export function isValidCtaUrl(raw: string): boolean {
  return absolute(raw, true);
}

/** The page's website: http or https. */
export function isValidWebsiteUrl(raw: string): boolean {
  return absolute(raw, false);
}

export function isValidContactEmail(raw: string): boolean {
  return raw.length <= PAGE_EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
}

/** Optional leading +, then digits and common separators; 6–15 digits; at most 20 characters. */
export function isValidContactPhone(raw: string): boolean {
  if (raw.length > PAGE_PHONE_MAX || !/^\+?[0-9 ().-]+$/.test(raw)) {
    return false;
  }
  const digits = raw.replace(/[^0-9]/g, '').length;
  return digits >= 6 && digits <= 15;
}

/** A `tel:` href: the leading + and the digits, nothing else. */
export function telHref(phone: string): string {
  const plus = phone.trim().startsWith('+') ? '+' : '';
  return `tel:${plus}${phone.replace(/[^0-9]/g, '')}`;
}

export function mailtoHref(email: string): string {
  return `mailto:${encodeURIComponent(email.trim()).replace(/%40/g, '@')}`;
}

/**
 * Where a page's call to action points, or null when it cannot be rendered honestly — a URL type whose link is
 * not https, or a CALL/EMAIL button whose contact detail is not visible to this reader. A button that goes
 * nowhere is worse than no button.
 */
export function ctaHref(page: {
  ctaType?: string;
  ctaUrl?: string;
  contactPhone?: string;
  contactEmail?: string;
}): { type: PageCtaType; href: string; external: boolean } | null {
  if (!isPageCtaType(page.ctaType)) {
    return null;
  }
  const type = page.ctaType;
  if (type === 'CALL') {
    return page.contactPhone ? { type, href: telHref(page.contactPhone), external: false } : null;
  }
  if (type === 'EMAIL') {
    return page.contactEmail
      ? { type, href: mailtoHref(page.contactEmail), external: false }
      : null;
  }
  return page.ctaUrl && isValidCtaUrl(page.ctaUrl)
    ? { type, href: page.ctaUrl.trim(), external: true }
    : null;
}
