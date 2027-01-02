'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { declineSelectedMessageRequest } from '../messaging-actions';
import { RequestRowActions } from './RequestRowActions';

type Row = {
  conversationId: string;
  requestId?: string;
  selectable: boolean;
  label: string;
  content: ReactNode;
  open: ReactNode;
};
type Mode = 'single' | 'select' | 'confirm' | 'running' | 'review';
type Result = { confirmed: number; unknown: number; unsent: number };

/** Selection belongs to one exact, currently rendered tray. A completed or uncertain batch
 * retires the document's stale decision controls; the only way forward is a fresh owned read. */
export function RequestBulkTray({ owner, rows }: { owner: string; rows: Row[] }) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const initial = useRef({ owner, rows });
  const retired = useRef(false);
  if (activeViewer !== owner || initial.current.owner !== owner || initial.current.rows !== rows)
    retired.current = true;
  const ownerCurrent = Boolean(owner) && !retired.current;
  const live = useRef(ownerCurrent);
  live.current = ownerCurrent;
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const [mode, setMode] = useState<Mode>('single');
  const modeRef = useRef<Mode>('single');
  const [singleStarted, setSingleStarted] = useState(false);
  const singleRef = useRef(false);
  const [selected, setSelected] = useState<string[]>([]);
  const selection = useRef<string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const current = () => mounted.current && live.current && !retired.current;
  const running = () => current() && modeRef.current === 'running';
  const changeMode = (next: Mode) => {
    modeRef.current = next;
    setMode(next);
  };
  const eligible = rows.filter((row) => row.selectable && typeof row.requestId === 'string');
  const requestsPath = '/messages/requests';
  const review = () => (
    <a href={requestsPath} className="nx-btn-secondary">
      {t('messages.reloadRequests')}
    </a>
  );

  function claimDecision(): boolean {
    if (!current() || modeRef.current !== 'single') return false;
    singleRef.current = true;
    setSingleStarted(true);
    return true;
  }
  function enter() {
    if (!current() || singleRef.current || modeRef.current !== 'single' || !eligible.length) return;
    selection.current = [];
    setSelected([]);
    changeMode('select');
  }
  function choose(id: string | undefined, checked: boolean) {
    if (
      !id ||
      !current() ||
      modeRef.current !== 'select' ||
      !eligible.some((row) => row.requestId === id)
    )
      return;
    selection.current = checked
      ? [...new Set([...selection.current, id])]
      : selection.current.filter((value) => value !== id);
    setSelected(selection.current);
  }
  function cancel() {
    if (!current()) return;
    if (modeRef.current === 'confirm') {
      changeMode('select');
      return;
    }
    if (modeRef.current !== 'select') return;
    selection.current = [];
    setSelected([]);
    changeMode('single');
  }
  function confirm() {
    if (!current() || modeRef.current !== 'select' || selection.current.length === 0) return;
    changeMode('confirm');
  }
  async function run() {
    if (!current() || modeRef.current !== 'confirm' || singleRef.current) return;
    const snapshot = eligible.filter(
      (row) => row.requestId && selection.current.includes(row.requestId),
    );
    if (snapshot.length === 0 || snapshot.length !== selection.current.length) return;
    changeMode('running');
    let confirmed = 0,
      attempted = 0;
    for (const row of snapshot) {
      if (!running() || !row.requestId) return;
      attempted++;
      try {
        const receipt = await declineSelectedMessageRequest(row.requestId, owner);
        if (!running()) return;
        if (receipt?.ok !== true || receipt.code !== undefined || receipt.error !== undefined) {
          if (receipt?.code === 'DRAFT_SCOPE_CHANGED') {
            retired.current = true;
            changeMode('review');
            return;
          }
          break;
        }
        confirmed++;
      } catch {
        if (!running()) return;
        break;
      }
    }
    if (!running()) return;
    setResult({ confirmed, unknown: attempted - confirmed, unsent: snapshot.length - attempted });
    selection.current = [];
    setSelected([]);
    changeMode('review');
  }

  if (!ownerCurrent)
    return (
      <div role="alert" className="nx-card space-y-8 p-16">
        {review()}
      </div>
    );
  if (mode === 'review')
    return (
      <div className="nx-card space-y-8 p-16">
        {result ? <p role="status">{t('messages.bulkResult', result)}</p> : null}
        {review()}
      </div>
    );
  const selecting = mode === 'select' || mode === 'confirm' || mode === 'running';
  return (
    <div className="space-y-12">
      {eligible.length > 0 && mode === 'single' ? (
        <div className="flex flex-wrap items-center gap-8">
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={!ready || singleStarted}
            onClick={enter}
          >
            {t('messages.bulkSelect')}
          </button>
          {singleStarted ? review() : null}
        </div>
      ) : null}
      {selecting ? (
        <div className="nx-card space-y-8 p-12">
          <p role="status">{t('messages.bulkSelected', { count: selected.length })}</p>
          {mode === 'confirm' ? (
            <>
              <h2 className="text-base font-semibold">{t('messages.bulkConfirmTitle')}</h2>
              <p>{t('messages.bulkConfirmBody', { count: selected.length })}</p>
            </>
          ) : null}
          {mode === 'running' ? (
            <p role="status">{t('messages.declining')}</p>
          ) : (
            <div className="flex flex-wrap gap-8">
              <button
                type="button"
                className="nx-btn-danger"
                disabled={!ready || selected.length === 0}
                onClick={mode === 'confirm' ? () => void run() : confirm}
              >
                {t(mode === 'confirm' ? 'messages.bulkConfirmAction' : 'messages.bulkDecline')}
              </button>
              <button type="button" className="nx-btn-secondary" onClick={cancel}>
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      ) : null}
      <ul className="nx-card divide-y divide-border">
        {rows.map((row) => (
          <li key={row.conversationId} className="space-y-8 p-12">
            {row.content}
            <div className="flex flex-wrap items-center gap-8 ps-48">
              {mode === 'single' ? (
                <>
                  {row.open}
                  {row.requestId ? (
                    <RequestRowActions
                      requestId={row.requestId}
                      conversationId={row.conversationId}
                      claimDecision={claimDecision}
                    />
                  ) : null}
                </>
              ) : row.selectable && row.requestId ? (
                <label className="flex min-h-tap items-center gap-8 text-sm">
                  <input
                    type="checkbox"
                    checked={selected.includes(row.requestId)}
                    disabled={!ready || mode !== 'select'}
                    onChange={(event) => choose(row.requestId, event.currentTarget.checked)}
                  />
                  {t('messages.bulkSelectRow', { name: row.label })}
                </label>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
