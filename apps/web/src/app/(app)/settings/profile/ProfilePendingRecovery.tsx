'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/i18n/client';

const PROFILE_RECOVERY_DELAY_MS = 5_000;

/** Mounted only while the existing form action is pending. Never infers a write outcome. */
export function ProfilePendingRecovery() {
  const t = useT();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (active) setVisible(true);
    }, PROFILE_RECOVERY_DELAY_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  if (!visible) return null;

  return (
    <div className="space-y-4">
      <p role="status" className="text-sm text-text-muted">
        {t('settings.profilePage.pendingSaveNote')}
      </p>
      <a
        href="/settings/profile"
        target="_blank"
        rel="noopener noreferrer"
        className="nx-focusable rounded-sm text-sm underline"
      >
        {t('settings.profilePage.openSeparate')}
      </a>
    </div>
  );
}
