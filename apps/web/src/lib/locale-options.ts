import { UI_LOCALES } from '@/i18n/config';

/**
 * Choices for country, language and timezone, with names from the runtime's own ICU data.
 *
 * Codes only — names come from `Intl.DisplayNames`, so they appear in the reader's language and nobody has to
 * maintain a translated list of 249 countries by hand.
 */

/** ISO 3166-1 alpha-2, officially assigned codes. */
const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY ' +
  'BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK ' +
  'FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR ' +
  'IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ' +
  'ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM ' +
  'PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF ' +
  'TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

/**
 * Languages offered in settings.
 *
 * English and Hindi have screens: `src/i18n/messages/{en,hi}.json`, chosen per request from the account's
 * saved locale (then the `nx_locale` cookie, then `Accept-Language`) by `i18n/server.ts`. Every other entry is
 * offered because dates, numbers and times format correctly in it, the page direction follows it (Arabic and
 * Urdu render right-to-left), and the server's emails and notifications use it where it has copy — while the
 * screens' words fall back to English until a catalogue exists. The settings screen says exactly that rather
 * than implying more. `TRANSLATED_LOCALES` is `i18n/config.ts`'s list, so the two cannot disagree.
 */
export const TRANSLATED_LOCALES = UI_LOCALES;

const LOCALES = [
  'en-IN',
  'en-US',
  'en-GB',
  'hi-IN',
  'bn-IN',
  'ta-IN',
  'te-IN',
  'mr-IN',
  'ur-PK',
  'ar',
  'es',
  'pt-BR',
  'fr',
  'de',
  'id',
  'ja',
  'ko',
  'zh-CN',
] as const;

export interface Option {
  value: string;
  label: string;
}

function displayNames(locale: string, type: 'region' | 'language'): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames([locale, 'en'], { type });
  } catch {
    return null;
  }
}

export function countryOptions(displayLocale = 'en'): Option[] {
  const names = displayNames(displayLocale, 'region');
  return COUNTRY_CODES.map((code) => ({ value: code, label: names?.of(code) ?? code })).sort(
    (a, b) => a.label.localeCompare(b.label, displayLocale),
  );
}

export function isCountryCode(value: string | undefined): value is string {
  return value !== undefined && COUNTRY_CODES.includes(value.toUpperCase());
}

export function languageOptions(displayLocale = 'en'): Option[] {
  const names = displayNames(displayLocale, 'language');
  return LOCALES.map((tag) => {
    // Each language is also named in itself, so a reader can find their own even if the list is in a
    // language they do not read.
    const own = displayNames(tag, 'language')?.of(tag);
    const here = names?.of(tag) ?? tag;
    return { value: tag, label: own && own !== here ? `${here} — ${own}` : here };
  });
}

/** Every IANA zone this runtime knows, as `Region/City`, labelled with its current UTC offset. */
export function timezoneOptions(): Option[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = ['UTC'];
  }
  const now = new Date();
  return zones.map((zone) => {
    let offset = '';
    try {
      offset =
        new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' })
          .formatToParts(now)
          .find((part) => part.type === 'timeZoneName')?.value ?? '';
    } catch {
      offset = '';
    }
    return { value: zone, label: `${zone.replace(/_/g, ' ')}${offset ? ` (${offset})` : ''}` };
  });
}

/**
 * A best guess at the country from `Accept-Language` (`en-IN` → `IN`), used only to pre-select the list.
 * The user confirms it; nothing is decided from this.
 */
export function guessCountry(acceptLanguage: string | null): string | undefined {
  const first = acceptLanguage?.split(',')[0]?.trim();
  const region = first?.split(/[-_]/)[1]?.toUpperCase();
  return isCountryCode(region) ? region : undefined;
}

/** The first `Accept-Language` tag, if it is a sensible length for the API's `locale` field. */
export function preferredLocale(acceptLanguage: string | null): string | undefined {
  const first = acceptLanguage?.split(',')[0]?.split(';')[0]?.trim();
  return first && first.length <= 10 && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(first)
    ? first
    : undefined;
}
