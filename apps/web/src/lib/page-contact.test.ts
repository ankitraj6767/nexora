import { describe, expect, it } from 'vitest';
import {
  ctaHref,
  ctaNeedsUrl,
  isValidContactEmail,
  isValidContactPhone,
  isValidCtaUrl,
  isValidWebsiteUrl,
  telHref,
} from './page-contact';

describe('page contact rules (mirroring PageContactRules)', () => {
  it('accepts only https for a call-to-action link', () => {
    expect(isValidCtaUrl('https://shop.example.com/sale')).toBe(true);
    expect(isValidCtaUrl('http://shop.example.com')).toBe(false);
    expect(isValidCtaUrl('javascript:alert(1)')).toBe(false);
    expect(isValidCtaUrl('https://localhost/x')).toBe(false);
    expect(isValidCtaUrl('https://bank.example@evil.example/')).toBe(false);
    expect(isValidCtaUrl('https://exa mple.com')).toBe(false);
  });

  it('accepts http or https for the website', () => {
    expect(isValidWebsiteUrl('http://example.org')).toBe(true);
    expect(isValidWebsiteUrl('https://example.org')).toBe(true);
    expect(isValidWebsiteUrl('ftp://example.org')).toBe(false);
    expect(isValidWebsiteUrl('example.org')).toBe(false);
  });

  it('checks phone shape: optional +, 6–15 digits, at most 20 characters', () => {
    expect(isValidContactPhone('+91 98765 43210')).toBe(true);
    expect(isValidContactPhone('12345')).toBe(false);
    expect(isValidContactPhone('+1 (555) 010-9999')).toBe(true);
    expect(isValidContactPhone('call me maybe')).toBe(false);
    expect(isValidContactPhone('+1 2 3 4 5 6 7 8 9 0 1')).toBe(false);
  });

  it('checks a loose email shape', () => {
    expect(isValidContactEmail('hello@example.com')).toBe(true);
    expect(isValidContactEmail('hello@example')).toBe(false);
    expect(isValidContactEmail('a b@example.com')).toBe(false);
  });

  it('knows which button types need a link', () => {
    expect(ctaNeedsUrl('SHOP_NOW')).toBe(true);
    expect(ctaNeedsUrl('CALL')).toBe(false);
    expect(ctaNeedsUrl('EMAIL')).toBe(false);
  });
});

describe('ctaHref', () => {
  it('renders a CALL button as tel: only when the phone is visible', () => {
    expect(ctaHref({ ctaType: 'CALL', contactPhone: '+91 98765-43210' })).toEqual({
      type: 'CALL',
      href: 'tel:+919876543210',
      external: false,
    });
    expect(ctaHref({ ctaType: 'CALL' })).toBeNull();
  });

  it('renders EMAIL as mailto: and URL kinds as external https links', () => {
    expect(ctaHref({ ctaType: 'EMAIL', contactEmail: 'hi@example.com' })?.href).toBe(
      'mailto:hi@example.com',
    );
    expect(ctaHref({ ctaType: 'BOOK_NOW', ctaUrl: 'https://book.example.com' })).toEqual({
      type: 'BOOK_NOW',
      href: 'https://book.example.com',
      external: true,
    });
  });

  it('refuses an unknown type or a non-https link rather than rendering a dead button', () => {
    expect(ctaHref({ ctaType: 'DONATE', ctaUrl: 'https://x.example.com' })).toBeNull();
    expect(ctaHref({ ctaType: 'SHOP_NOW', ctaUrl: 'http://x.example.com' })).toBeNull();
    expect(ctaHref({})).toBeNull();
  });

  it('keeps only + and digits in tel: hrefs', () => {
    expect(telHref('(080) 1234 5678')).toBe('tel:08012345678');
  });
});
