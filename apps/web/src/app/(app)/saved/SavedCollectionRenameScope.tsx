'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import { canonicalCollectionDraft } from '@/lib/saved-collection-name';
import { Dialog } from '../../_ui/Dialog';
import { renameOwnCollection } from './collection-rename-action';
const REVIEW = '/saved';
type Stage = 'idle' | 'editing' | 'confirm' | 'pending' | 'confirmed' | 'review';
type Selection = { to: string; merge: boolean };
export function SavedCollectionRenameScope({
  viewerId,
  from,
  names,
  children,
}: {
  viewerId: string;
  from: string;
  names: string[];
  children: ReactNode;
}) {
  const t = useT(),
    active = useReactionViewer();
  const original = useRef({ viewerId, from }),
    retired = useRef(false),
    activeRef = useRef(active);
  activeRef.current = active;
  if (
    original.current.viewerId !== viewerId ||
    original.current.from !== from ||
    active !== viewerId
  )
    retired.current = true;
  const [mounted, setMounted] = useState(false),
    [stage, setStage] = useState<Stage>('idle'),
    [draft, setDraft] = useState(from),
    [selection, setSelection] = useState<Selection | null>(null);
  const alive = useRef(false),
    generation = useRef(0),
    lock = useRef(false),
    selected = useRef<Selection | null>(null);
  useEffect(() => {
    alive.current = true;
    setMounted(true);
    const at = generation.current;
    return () => {
      alive.current = false;
      generation.current = at + 1;
    };
  }, []);
  const current = () => alive.current && !retired.current && activeRef.current === viewerId;
  const canonical = canonicalCollectionDraft(draft),
    canEdit = mounted && !retired.current && active === viewerId && !lock.current;
  function open() {
    if (!current() || !canEdit || stage !== 'idle') return;
    setDraft(from);
    setStage('editing');
  }
  function close() {
    if (lock.current) return;
    selected.current = null;
    setSelection(null);
    setStage('idle');
  }
  function choose() {
    if (!current() || lock.current || stage !== 'editing' || !canonical || canonical === from)
      return;
    const next = { to: canonical, merge: names.includes(canonical) };
    selected.current = next;
    setSelection(next);
    setStage('confirm');
  }
  function back() {
    if (!current() || lock.current) return;
    selected.current = null;
    setSelection(null);
    setStage('editing');
  }
  async function confirm() {
    const attempt = selected.current;
    if (!current() || lock.current || stage !== 'confirm' || !attempt || attempt !== selection)
      return;
    lock.current = true;
    setStage('pending');
    const visit = generation.current;
    try {
      const receipt = await renameOwnCollection({
        viewerId,
        from,
        to: attempt.to,
        mergeConfirmed: attempt.merge,
      });
      if (!current() || generation.current !== visit) return;
      if (receipt.kind === 'retired') {
        retired.current = true;
        setStage('review');
        return;
      }
      setStage(
        receipt.kind === 'confirmed' &&
          receipt.to === attempt.to &&
          Number.isSafeInteger(receipt.moved) &&
          receipt.moved > 0
          ? 'confirmed'
          : 'review',
      );
    } catch {
      if (current() && generation.current === visit) setStage('review');
    }
  }
  if (retired.current)
    return (
      <section role="alert" className="nx-card p-24 text-center">
        <p>{t('saved.statusUnavailable')}</p>
        <a href={REVIEW} className="nx-btn-secondary mt-12">
          {t('saved.reviewAll')}
        </a>
      </section>
    );
  if (stage === 'pending' || stage === 'confirmed' || stage === 'review') {
    const confirmed = stage === 'confirmed',
      target = selection?.to;
    return (
      <section
        role={stage === 'review' ? 'alert' : 'status'}
        className="nx-card space-y-12 p-24 text-center"
      >
        <p>
          {t(
            stage === 'pending'
              ? 'saved.rename.pending'
              : confirmed
                ? 'saved.rename.confirmed'
                : 'saved.rename.unconfirmed',
          )}
        </p>
        {target ? (
          <p className="break-words text-sm text-text-muted">
            {t('saved.rename.attempted', { name: target })}
          </p>
        ) : null}
        {confirmed && target ? (
          <a
            href={`/saved?${new URLSearchParams({ collection: target })}`}
            className="nx-btn-primary"
          >
            {t('saved.rename.reviewCurrent')}
          </a>
        ) : stage === 'review' ? (
          <a href={REVIEW} target="_blank" rel="noopener noreferrer" className="nx-btn-secondary">
            {t('saved.rename.reviewNewTab')}
          </a>
        ) : null}
      </section>
    );
  }
  return (
    <div className="space-y-12">
      <div className="flex flex-wrap justify-end">
        <button type="button" className="nx-btn-secondary" disabled={!canEdit} onClick={open}>
          {t('saved.rename.open')}
        </button>
      </div>
      {children}
      <Dialog
        open={stage === 'editing' || stage === 'confirm'}
        title={t('saved.rename.title')}
        onClose={close}
        size="sm"
      >
        {stage === 'editing' ? (
          <div className="space-y-12">
            <label className="block space-y-4 text-sm font-medium">
              {t('saved.rename.name')}
              <input
                value={draft}
                maxLength={60}
                onChange={(event) => setDraft(event.target.value)}
                className="nx-input w-full"
              />
            </label>
            <p className="text-xs text-text-muted">{t('saved.rename.nameHint')}</p>
            <div className="flex flex-wrap justify-end gap-8">
              <button type="button" className="nx-btn-secondary" onClick={close}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="nx-btn-primary"
                disabled={!canonical || canonical === from || !canEdit}
                onClick={choose}
              >
                {t('saved.rename.continue')}
              </button>
            </div>
          </div>
        ) : stage === 'confirm' && selection ? (
          <div className="space-y-12">
            <p>
              {t(selection.merge ? 'saved.rename.mergeDetail' : 'saved.rename.confirmDetail', {
                from,
                to: selection.to,
              })}
            </p>
            <p className="text-sm text-text-muted">{t('saved.rename.mergeRisk')}</p>
            <div className="flex flex-wrap justify-end gap-8">
              <button type="button" className="nx-btn-secondary" onClick={back}>
                {t('common.back')}
              </button>
              <button
                type="button"
                className="nx-btn-primary"
                disabled={!canEdit}
                onClick={() => void confirm()}
              >
                {t(selection.merge ? 'saved.rename.mergeConfirm' : 'saved.rename.confirm')}
              </button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
