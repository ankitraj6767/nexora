'use client';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import { canonicalCollectionDraft } from '@/lib/saved-collection-name';
import { Dialog } from '../../_ui/Dialog';
import { UnsaveButton } from './UnsaveButton';
import { fileOwnSavedPost, type FilingDestination } from './collection-file-action';
const REVIEW = '/saved';
type Stage =
  | 'idle'
  | 'editing'
  | 'confirm'
  | 'pending'
  | 'confirmed'
  | 'review'
  | 'removing'
  | 'removed'
  | 'removalReview';
export function SavedPostFilingScope({
  viewerId,
  postId,
  names,
  collection,
  children,
}: {
  viewerId: string;
  postId: string;
  names: string[];
  collection?: string;
  children: ReactNode;
}) {
  const t = useT(),
    active = useReactionViewer();
  const destinationId = useId(),
    existingId = useId();
  const original = useRef({ viewerId, postId, collection }),
    retired = useRef(false),
    activeRef = useRef(active);
  activeRef.current = active;
  if (
    original.current.viewerId !== viewerId ||
    original.current.postId !== postId ||
    original.current.collection !== collection ||
    active !== viewerId
  )
    retired.current = true;
  const editing = useRef(false);
  const [mounted, setMounted] = useState(false),
    [stage, setStage] = useState<Stage>('idle'),
    [mode, setMode] = useState<'' | 'default' | 'existing' | 'new'>(''),
    [name, setName] = useState(''),
    [selection, setSelection] = useState<FilingDestination | null>(null);
  const alive = useRef(false),
    generation = useRef(0),
    lock = useRef(false),
    selected = useRef<FilingDestination | null>(null);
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
  const canEdit = mounted && !retired.current && active === viewerId && !lock.current;
  const currentFilter =
    collection === undefined ? REVIEW : `/saved?${new URLSearchParams({ collection })}`;
  const removalVisit = useRef<number | null>(null);
  function beginRemoval() {
    if (!current() || !canEdit || stage !== 'idle' || lock.current || editing.current) return false;
    lock.current = true;
    removalVisit.current = generation.current;
    setStage('removing');
    return true;
  }
  function settleRemoval(outcome: 'confirmed' | 'review') {
    if (!current() || removalVisit.current !== generation.current) return;
    removalVisit.current = null;
    setStage(outcome === 'confirmed' ? 'removed' : 'removalReview');
  }
  const canonical = canonicalCollectionDraft(name);
  const valid =
    mode === 'default' ||
    (mode === 'existing' && names.includes(name)) ||
    (mode === 'new' && canonical !== null);
  const label = (destination: FilingDestination) =>
    destination.mode === 'default' ? t('saved.unsorted') : destination.name;
  function open() {
    if (!current() || !canEdit || stage !== 'idle' || lock.current || editing.current) return;
    editing.current = true;
    setMode('');
    setName('');
    setStage('editing');
  }
  function close() {
    if (lock.current) return;
    editing.current = false;
    selected.current = null;
    setSelection(null);
    setStage('idle');
  }
  function choose() {
    if (!current() || lock.current || stage !== 'editing' || !valid) return;
    let next: FilingDestination;
    if (mode === 'default') next = { mode: 'default' };
    else if (mode === 'existing' && names.includes(name)) next = { mode: 'existing', name };
    else if (mode === 'new' && canonical) next = { mode: 'new', name: canonical };
    else return;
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
      const result = await fileOwnSavedPost({ viewerId, postId, destination: attempt });
      if (!current() || generation.current !== visit) return;
      if (result.kind === 'retired') {
        retired.current = true;
        setStage('review');
        return;
      }
      const expected = attempt.mode === 'default' ? null : attempt.name;
      setStage(
        result.kind === 'confirmed' &&
          result.collection === expected &&
          typeof result.created === 'boolean'
          ? 'confirmed'
          : 'review',
      );
    } catch {
      if (current() && generation.current === visit) setStage('review');
    }
  }
  if (retired.current)
    return (
      <p role="alert" className="nx-card p-16">
        {t('saved.statusUnavailable')}
      </p>
    );
  if (stage === 'removed' || stage === 'removalReview') {
    return (
      <div className="space-y-4">
        {stage === 'removalReview' ? children : null}
        <section
          role={stage === 'removed' ? 'status' : 'alert'}
          className="nx-card space-y-8 p-16 text-center"
        >
          <p>{t(stage === 'removed' ? 'saved.removed' : 'saved.changeUnconfirmed')}</p>
          <a href={currentFilter} className="nx-btn-secondary">
            {t('saved.reviewSaved')}
          </a>
        </section>
      </div>
    );
  }
  if (stage === 'pending' || stage === 'confirmed' || stage === 'review') {
    const confirmed = stage === 'confirmed';
    return (
      <section
        role={stage === 'review' ? 'alert' : 'status'}
        className="nx-card space-y-8 p-16 text-center"
      >
        <p>
          {t(
            stage === 'pending'
              ? 'saved.filing.pending'
              : confirmed
                ? 'saved.filing.confirmed'
                : 'saved.filing.unconfirmed',
          )}
        </p>
        {selection ? (
          <p className="break-words text-sm text-text-muted">
            {t('saved.filing.requested', { name: label(selection) })}
          </p>
        ) : null}
        {confirmed && selection ? (
          <a
            href={`/saved?${new URLSearchParams({ collection: selection.mode === 'default' ? '' : selection.name })}`}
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
    <div className="space-y-4">
      {children}
      <div className="flex flex-wrap justify-end gap-4 px-4">
        <UnsaveButton
          postId={postId}
          viewerId={viewerId}
          control={{
            disabled: !canEdit || stage !== 'idle',
            begin: beginRemoval,
            settle: settleRemoval,
          }}
        />
        <button
          type="button"
          className="nx-btn-ghost px-12 text-xs"
          disabled={!canEdit}
          onClick={open}
        >
          {t('saved.filing.open')}
        </button>
      </div>
      <Dialog
        open={stage === 'editing' || stage === 'confirm'}
        title={t('saved.filing.title')}
        onClose={close}
        size="sm"
      >
        {stage === 'editing' ? (
          <div className="space-y-12">
            <div className="space-y-4 text-sm font-medium">
              <label htmlFor={destinationId}>{t('saved.filing.destination')}</label>
              <select
                id={destinationId}
                value={mode}
                onChange={(event) => {
                  const value = event.target.value;
                  if (
                    value === '' ||
                    value === 'default' ||
                    value === 'existing' ||
                    value === 'new'
                  ) {
                    setMode(value);
                    setName('');
                  }
                }}
                className="nx-input w-full"
              >
                <option value="">{t('saved.filing.choose')}</option>
                <option value="default">{t('saved.unsorted')}</option>
                {names.length ? (
                  <option value="existing">{t('saved.filing.existing')}</option>
                ) : null}
                <option value="new">{t('saved.filing.new')}</option>
              </select>
            </div>
            {mode === 'existing' ? (
              <div className="space-y-4 text-sm font-medium">
                <label htmlFor={existingId}>{t('saved.filing.existingName')}</label>
                <select
                  id={existingId}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="nx-input w-full"
                >
                  <option value="">{t('saved.filing.choose')}</option>
                  {names.map((row) => (
                    <option key={row} value={row}>
                      {row}
                    </option>
                  ))}
                </select>
              </div>
            ) : mode === 'new' ? (
              <label className="block space-y-4 text-sm font-medium">
                {t('saved.filing.newName')}
                <input
                  value={name}
                  maxLength={60}
                  onChange={(event) => setName(event.target.value)}
                  className="nx-input w-full"
                />
              </label>
            ) : null}
            <div className="flex flex-wrap justify-end gap-8">
              <button type="button" className="nx-btn-secondary" onClick={close}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="nx-btn-primary"
                disabled={!valid || !canEdit}
                onClick={choose}
              >
                {t('saved.filing.review')}
              </button>
            </div>
          </div>
        ) : stage === 'confirm' && selection ? (
          <div className="space-y-12">
            <p>
              {t(
                selection.mode === 'default'
                  ? 'saved.filing.confirmDefault'
                  : 'saved.filing.confirmDetail',
                { name: label(selection) },
              )}
            </p>
            <p className="text-sm text-text-muted">{t('saved.filing.raceCopy')}</p>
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
                {t('saved.filing.confirm')}
              </button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
