'use client';

import { useState } from 'react';
import { useT } from '@/i18n/client';

/**
 * Recovery codes, shown exactly once.
 *
 * The server has no endpoint that returns them again (`shownOnce: true`), so this is the only moment the
 * user can keep them. The panel therefore does not dismiss itself: it stays until the user says they have
 * saved them, and offers copy and download so "saving" does not mean retyping ten codes.
 */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const download = () => {
    const blob = new Blob([`${text}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="region"
      aria-labelledby="recovery-heading"
      className="mt-12 space-y-12 rounded-md border border-warning bg-warning-subtle p-12"
    >
      <p id="recovery-heading" className="text-sm font-semibold text-text">
        {t('security.recovery.heading')}
      </p>
      <p className="text-xs text-text">{t('security.recovery.body')}</p>
      <ul
        aria-label={t('security.recovery.listLabel')}
        className="grid grid-cols-2 gap-4 rounded-md bg-surface p-12 font-mono text-sm text-text"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-8">
        <button type="button" className="nx-btn-secondary" onClick={() => void copy()}>
          <span aria-live="polite">
            {copied ? t('security.recovery.copied') : t('common.copy')}
          </span>
        </button>
        <button type="button" className="nx-btn-secondary" onClick={download}>
          {t('security.recovery.download')}
        </button>
        <button type="button" className="nx-btn-primary" onClick={onDone}>
          {t('security.recovery.saved')}
        </button>
      </div>
    </div>
  );
}
