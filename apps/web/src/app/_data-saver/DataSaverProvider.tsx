'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import type { DataSaverChoice } from '@/lib/data-saver';
import { connectionInfo } from '@/lib/network';

const DataSaverContext = createContext(false);

/**
 * Whether to save data right now. See `lib/data-saver.ts`.
 *
 * The first render uses what the server knew (the cookie and the `Save-Data` header), so the image URLs in the
 * server-rendered HTML are already the small ones — deciding only after hydration would download both sizes.
 */
export function useDataSaver(): boolean {
  return useContext(DataSaverContext);
}

function browserAsksToSave(): boolean {
  if (connectionInfo()?.saveData === true) {
    return true;
  }
  return window.matchMedia?.('(prefers-reduced-data: reduce)').matches ?? false;
}

export function DataSaverProvider({
  choice,
  serverActive,
  children,
}: {
  choice: DataSaverChoice;
  /** The server's answer: the explicit choice, or `Save-Data: on` under "system". */
  serverActive: boolean;
  children: React.ReactNode;
}) {
  const [active, setActive] = useState(serverActive);

  useEffect(() => {
    if (choice !== 'system') {
      setActive(choice === 'on');
      return;
    }
    const update = () => setActive(serverActive || browserAsksToSave());
    update();
    const connection = connectionInfo();
    const query = window.matchMedia?.('(prefers-reduced-data: reduce)');
    connection?.addEventListener?.('change', update);
    query?.addEventListener?.('change', update);
    return () => {
      connection?.removeEventListener?.('change', update);
      query?.removeEventListener?.('change', update);
    };
  }, [choice, serverActive]);

  return <DataSaverContext.Provider value={active}>{children}</DataSaverContext.Provider>;
}
