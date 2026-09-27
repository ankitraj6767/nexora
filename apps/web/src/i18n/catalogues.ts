import en from './messages/en.json';
import hi from './messages/hi.json';
import type { UiLocale } from './config';
import type { Messages } from './translate';

/**
 * Every catalogue, typed against English.
 *
 * `satisfies Messages` is the parity check: a key present in `en.json` and missing from `hi.json` is a type
 * error here, so the build fails instead of a Hindi reader meeting an English string nobody noticed.
 */
const hindi = hi satisfies Messages;

export const CATALOGUES: Record<UiLocale, Messages> = { en, hi: hindi };

export function catalogueFor(locale: UiLocale): Messages {
  return CATALOGUES[locale];
}
