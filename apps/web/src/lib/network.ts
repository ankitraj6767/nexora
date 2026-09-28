/**
 * What the browser says about its connection and device, for the analytics context and for data saver.
 * Browser only; every function returns the "don't know" answer during server rendering.
 */

/** The parts of `navigator.connection` this reads. Not in the DOM typings, and absent outside Chromium. */
export interface NetworkInformationLike {
  readonly saveData?: boolean;
  readonly type?: string;
  addEventListener?(type: 'change', listener: () => void): void;
  removeEventListener?(type: 'change', listener: () => void): void;
}

interface NavigatorExtras {
  readonly connection?: NetworkInformationLike;
  readonly deviceMemory?: number;
  readonly globalPrivacyControl?: boolean;
}

export function extras(): NavigatorExtras {
  return typeof navigator === 'undefined' ? {} : (navigator as Navigator & NavigatorExtras);
}

export function connectionInfo(): NetworkInformationLike | undefined {
  return extras().connection;
}

/** Whether the connection is metered, as far as a browser can tell: cellular, or the user asked to save data. */
export function isMeteredConnection(): boolean {
  const connection = connectionInfo();
  return connection?.saveData === true || connection?.type === 'cellular';
}
