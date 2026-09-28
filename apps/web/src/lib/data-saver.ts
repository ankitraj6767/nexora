/**
 * Data saver: a per-device choice, stored the way the theme and accessibility choices are (a readable cookie the
 * root layout turns into an attribute on `<html>`), because there is no account preference for it on the API and
 * because it describes a connection rather than a person — the same somebody wants it on a phone plan and not on
 * office wifi.
 *
 * <h2>"Follow my browser" is the default</h2>
 * The browser already has a signal for this. Chromium's data-saving modes send `Save-Data: on` with every request
 * and expose `navigator.connection.saveData`; `prefers-reduced-data` is the media-query form where it is supported.
 * Under the default, any of them turns data saver on. The explicit choices override both ways: "on" saves data on
 * an unmetered connection, "off" is for somebody who has decided the video matters more.
 *
 * <h2>What it changes</h2>
 * No video autoplay and no preloading (poster only; the stream attaches on a tap, capped to the lowest rung); the
 * small image rendition instead of the medium one; no link-preview images from third-party sites. Each of those
 * reads `useDataSaver()` from `app/_data-saver/DataSaverProvider.tsx`.
 */

export const DATA_SAVER_COOKIE = 'nx_data_saver';

export const DATA_SAVER_CHOICES = ['system', 'on', 'off'] as const;

export type DataSaverChoice = (typeof DATA_SAVER_CHOICES)[number];

export function isDataSaverChoice(value: unknown): value is DataSaverChoice {
  return typeof value === 'string' && (DATA_SAVER_CHOICES as readonly string[]).includes(value);
}

export function readDataSaver(value: string | undefined): DataSaverChoice {
  return isDataSaverChoice(value) ? value : 'system';
}

/** Whether the request asked to save data (`Save-Data: on`, RFC-draft client hint). */
export function saveDataRequested(header: string | null): boolean {
  return header?.trim().toLowerCase() === 'on';
}

/**
 * What the server knows at render time: the explicit choice, or the browser's header under "system". The client
 * can only add to this under "system" (a `saveData` flag or media query the header did not reflect).
 */
export function dataSaverActive(choice: DataSaverChoice, saveDataHeader: boolean): boolean {
  return choice === 'on' || (choice === 'system' && saveDataHeader);
}
