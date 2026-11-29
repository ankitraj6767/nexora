import type en from './messages/en.json';
import type { UiLocale } from './config';

/**
 * The message lookup, shared by the server and client entry points.
 *
 * <h2>Why not a library</h2>
 * The whole requirement is: nested JSON catalogues, `{name}` interpolation, CLDR plurals, and a compile-time
 * error for a key that does not exist. `Intl.PluralRules` is built into every runtime we ship to, so the
 * remaining code is the forty lines below — smaller than the configuration a framework would need, and with
 * no provider, middleware or routing convention to adopt along with it.
 *
 * <h2>Keys are checked by the compiler</h2>
 * `MessageKey` is derived from `en.json`, so `t('nav.hoem')` fails `tsc` rather than rendering the key at
 * somebody. `hi.json` is typed as `Messages` where it is loaded, so a key added to English and forgotten in
 * Hindi also fails the build instead of silently falling back.
 */

export type Messages = typeof en;

/** A plural message: CLDR categories, `other` required because every language has it. */
interface PluralMessage {
  other: string;
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
}

type Leaf = string | PluralMessage;

/** Dotted paths to every leaf. A plural object is a leaf, not a branch. */
type Paths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : T[K] extends { other: string }
      ? `${Prefix}${K}`
      : Paths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type MessageKey = Paths<Messages>;

export type MessageValues = Record<string, string | number>;

export type Translator = (key: MessageKey, values?: MessageValues) => string;

function lookup(messages: unknown, key: string): Leaf | undefined {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (node === null || typeof node !== 'object') {
      return undefined;
    }
    node = (node as Record<string, unknown>)[part];
  }
  if (typeof node === 'string') {
    return node;
  }
  if (node && typeof node === 'object' && typeof (node as PluralMessage).other === 'string') {
    return node as PluralMessage;
  }
  return undefined;
}

function interpolate(template: string, values: MessageValues | undefined, locale: string): string {
  if (!values) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    if (value === undefined) {
      return match;
    }
    // Numbers are formatted for the locale, so "1,200" is "1,200" in English and the same digits grouped
    // correctly elsewhere, rather than a bare "1200".
    return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : value;
  });
}

/**
 * Builds `t()` for one catalogue, with an optional per-key fallback.
 *
 * The fallback is per key rather than per catalogue so a partially translated language still shows every
 * string it has. It should never trigger for Hindi (the compiler enforces parity), but it keeps a catalogue
 * edited by hand at runtime from blanking a screen.
 */
export function createTranslator(
  locale: UiLocale,
  messages: Messages,
  fallback?: Messages,
): Translator {
  const plurals = new Intl.PluralRules(locale);
  return (key, values) => {
    const leaf = lookup(messages, key) ?? (fallback ? lookup(fallback, key) : undefined);
    if (leaf === undefined) {
      // Unreachable for a typed key. Rendering the key is the least-bad visible outcome and is easy to spot.
      return key;
    }
    if (typeof leaf === 'string') {
      return interpolate(leaf, values, locale);
    }
    const count = typeof values?.count === 'number' ? values.count : 0;
    const category = (
      count === 0 && leaf.zero ? 'zero' : plurals.select(count)
    ) as keyof PluralMessage;
    return interpolate(leaf[category] ?? leaf.other, values, locale);
  };
}
