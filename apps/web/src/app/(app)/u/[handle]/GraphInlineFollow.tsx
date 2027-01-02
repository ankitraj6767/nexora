'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import {
  changeGraphFollowState,
  readGraphFollowState,
  type InlineFollowState,
  type InlineFollowResult,
} from './graph-inline-follow-actions';
import type { GraphListKind } from './graph-list';

type Props = {
  owner: string;
  targetId: string;
  listOwnerId: string;
  list: GraphListKind;
  reviewHref: string;
  personLabel: string;
};
type Mode = 'initial' | 'ready' | 'review' | 'changed' | 'listReview';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function exactState(receipt: InlineFollowResult): InlineFollowState | null {
  if (
    receipt?.kind !== 'ready' ||
    typeof receipt.state?.following !== 'boolean' ||
    typeof receipt.state.pending !== 'boolean' ||
    (receipt.state.following && receipt.state.pending)
  )
    return null;
  return receipt.state;
}

/** A row has no relationship state until the caller explicitly reads this exact current target. */
export function GraphInlineFollow(props: Props) {
  const { owner, targetId, listOwnerId, list, reviewHref, personLabel } = props;
  const t = useT();
  const activeViewer = useReactionViewer();
  const initial = useRef(props);
  const retired = useRef(false);
  if (
    activeViewer !== owner ||
    !uuid.test(owner) ||
    !uuid.test(targetId) ||
    !uuid.test(listOwnerId) ||
    owner.toLowerCase() === targetId.toLowerCase() ||
    initial.current.owner !== owner ||
    initial.current.targetId !== targetId ||
    initial.current.listOwnerId !== listOwnerId ||
    initial.current.list !== list ||
    initial.current.reviewHref !== reviewHref ||
    initial.current.personLabel !== personLabel
  )
    retired.current = true;
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const [mode, setMode] = useState<Mode>('initial');
  const phase = useRef<Mode>('initial');
  const [state, setState] = useState<InlineFollowState | null>(null);
  const exact = useRef<InlineFollowState | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const current = () => mounted.current && !retired.current;
  const commit = (next: Mode, value: InlineFollowState | null) => {
    phase.current = next;
    exact.current = value;
    setMode(next);
    setState(value);
  };
  function begin() {
    if (!current() || locked.current || phase.current === 'listReview') return false;
    locked.current = true;
    setBusy(true);
    return true;
  }
  function end() {
    if (current()) {
      locked.current = false;
      setBusy(false);
    }
  }
  async function read() {
    if (
      (phase.current !== 'initial' && phase.current !== 'review' && phase.current !== 'changed') ||
      !begin()
    )
      return;
    try {
      const receipt = await readGraphFollowState(targetId, owner);
      if (!current()) return;
      if (receipt?.kind === 'retired') {
        retired.current = true;
        commit('review', null);
        return;
      }
      const value = exactState(receipt);
      commit(value ? 'ready' : 'review', value);
    } catch {
      if (current()) commit('review', null);
    } finally {
      end();
    }
  }
  async function change(source: InlineFollowState) {
    // A handler from the previous render must never turn a second click into the opposite action.
    if (phase.current !== 'ready' || exact.current !== source || !begin()) return;
    const operation = source.following || source.pending ? 'unfollow' : 'follow';
    try {
      const receipt = await changeGraphFollowState(targetId, owner, operation, source);
      if (!current()) return;
      if (receipt?.kind === 'retired') {
        retired.current = true;
        commit('review', null);
        return;
      }
      if (receipt?.kind === 'changed') {
        commit('changed', null);
        return;
      }
      const value = exactState(receipt);
      const agrees = Boolean(
        value &&
          (operation === 'follow'
            ? value.following !== value.pending
            : !value.following && !value.pending),
      );
      if (!value || !agrees) {
        commit('review', null);
        return;
      }
      if (operation === 'unfollow' && list === 'following' && listOwnerId === owner) {
        commit('listReview', null);
        return;
      }
      commit('ready', value);
    } catch {
      if (current()) commit('review', null);
    } finally {
      end();
    }
  }
  if (retired.current) return null;
  if (mode === 'listReview')
    return (
      <a href={reviewHref} className="nx-btn-secondary text-xs">
        {t('graphList.reviewFollowing')}
      </a>
    );
  if (mode !== 'ready' || !state)
    return (
      <div className="space-y-4">
        {mode === 'review' || mode === 'changed' ? (
          <p role="status" className="text-xs text-text-muted">
            {t(
              mode === 'changed' ? 'graphList.relationshipChanged' : 'graphList.relationshipReview',
            )}
          </p>
        ) : null}
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          disabled={!ready || busy}
          aria-label={t('graphList.followControlFor', {
            action: busy
              ? t('common.loading')
              : t(mode !== 'initial' ? 'graphList.reviewRelationship' : 'graphList.followOptions'),
            name: personLabel,
          })}
          onClick={() => void read()}
        >
          {busy
            ? t('common.loading')
            : t(mode !== 'initial' ? 'graphList.reviewRelationship' : 'graphList.followOptions')}
        </button>
      </div>
    );
  return (
    <div className="space-y-4">
      {state.following || state.pending ? (
        <p role="status" className="text-xs text-text-muted">
          {t(
            state.following ? 'profile.publicActions.following' : 'profile.publicActions.requested',
          )}
        </p>
      ) : null}
      <button
        type="button"
        className="nx-btn-secondary text-xs"
        disabled={!ready || busy}
        aria-label={t('graphList.followControlFor', {
          action: busy
            ? t('common.loading')
            : t(
                state.following
                  ? 'graphList.unfollow'
                  : state.pending
                    ? 'graphList.withdrawFollow'
                    : 'profile.publicActions.follow',
              ),
          name: personLabel,
        })}
        onClick={() => void change(state)}
      >
        {busy
          ? t('common.loading')
          : t(
              state.following
                ? 'graphList.unfollow'
                : state.pending
                  ? 'graphList.withdrawFollow'
                  : 'profile.publicActions.follow',
            )}
      </button>
    </div>
  );
}
