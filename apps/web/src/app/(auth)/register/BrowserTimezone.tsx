'use client';

import { useEffect, useState } from 'react';

/**
 * The browser's IANA timezone, as a hidden field.
 *
 * Read from `Intl` rather than asked for: nobody knows their zone's IANA name, and the browser does. It decides
 * when event reminders and quiet hours happen, and can be changed later in Settings → Language and region.
 * Empty until mounted, in which case the API applies its own default — never a wrong zone invented here.
 */
export function BrowserTimezone() {
  const [zone, setZone] = useState('');
  useEffect(() => {
    try {
      setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    } catch {
      setZone('');
    }
  }, []);
  return <input type="hidden" name="timezone" value={zone} />;
}
