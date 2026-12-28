'use client';

import { useEffect, useState, type ComponentProps } from 'react';
import { useT } from '@/i18n/client';
import type { CaptionsPanel } from './CaptionsPanel';

/** Only the server's existing manageable-video branch renders this boundary. The original
 * caption editor is loaded there, rather than charged to every text/anonymous post view. */
export function CaptionsPanelBoundary(props: ComponentProps<typeof CaptionsPanel>) {
  const t = useT();
  const [Panel, setPanel] = useState<typeof CaptionsPanel | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void import('./CaptionsPanel').then(
      (module) => {
        if (current) setPanel(() => module.CaptionsPanel);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);
  if (Panel) return <Panel {...props} />;
  return (
    <section aria-labelledby="captions-heading" className="nx-card p-16">
      <h2 id="captions-heading" className="text-base font-semibold text-text">
        {t('captions.title')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('captions.lead')}</p>
      {failed ? (
        <div role="alert" className="mt-12">
          <p>{t('captions.loadError')}</p>
          <button
            type="button"
            className="nx-btn-secondary mt-8"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : (
        <p role="status" className="mt-12 text-sm text-text-muted">
          {t('common.loading')}
        </p>
      )}
    </section>
  );
}
