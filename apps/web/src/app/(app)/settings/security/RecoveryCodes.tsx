'use client';

import { useState } from 'react';

/**
 * Recovery codes, shown exactly once.
 *
 * The server has no endpoint that returns them again (`shownOnce: true`), so this is the only moment the
 * user can keep them. The panel therefore does not dismiss itself: it stays until the user says they have
 * saved them, and offers copy and download so "saving" does not mean retyping ten codes.
 */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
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
        Save your recovery codes now
      </p>
      <p className="text-xs text-text">
        Each code signs you in once if you lose your phone. They will not be shown again. Keep them
        somewhere safe and private, like a password manager.
      </p>
      <ul
        aria-label="Recovery codes"
        className="grid grid-cols-2 gap-4 rounded-md bg-surface p-12 font-mono text-sm text-text"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-8">
        <button type="button" className="nx-btn-secondary" onClick={() => void copy()}>
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <button type="button" className="nx-btn-secondary" onClick={download}>
          Download
        </button>
        <button type="button" className="nx-btn-primary" onClick={onDone}>
          I’ve saved them
        </button>
      </div>
    </div>
  );
}
