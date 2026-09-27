import { UI_LOCALES, primaryLanguage } from '@/i18n/config';
import { getT } from '@/i18n/server';
import { setDeviceLocale } from '../locale-actions';

/**
 * A language choice for somebody who is not signed in, remembered on this device.
 *
 * A plain form posting to a Server Action, so it works before hydration and without JavaScript. Only the
 * languages that have screens are offered: offering all eighteen of the account's locale list here would
 * promise translated screens that do not exist. (Signed-in readers choose from the full list in settings,
 * where the screen explains what a non-translated choice still changes.)
 *
 * Each language is named in itself, so a reader can find their own even in a language they do not read.
 */
export async function LanguageSwitcher({ current }: { current: string }) {
  const t = await getT();
  const active = primaryLanguage(current);
  return (
    <form action={setDeviceLocale} className="flex items-center gap-8">
      <label htmlFor="device-locale" className="text-xs text-text-muted">
        {t('common.language')}
      </label>
      <select
        id="device-locale"
        name="locale"
        defaultValue={UI_LOCALES.find((code) => code === active) ?? 'en'}
        className="nx-input w-auto py-4 text-xs"
      >
        {UI_LOCALES.map((code) => (
          <option key={code} value={code} lang={code}>
            {new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code}
          </option>
        ))}
      </select>
      <button type="submit" className="nx-btn-secondary min-h-0 px-12 py-4 text-xs">
        {t('common.save')}
      </button>
    </form>
  );
}
