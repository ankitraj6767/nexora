'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { CreateStoryState } from '../../stories-actions';
import { useT } from '@/i18n/client';

/** A synchronous submit lock, held after an ambiguous write until the owner reviews Stories. */
export function useStoryPublication() {
  const t = useT();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const state = useRef<'idle' | 'pending' | 'unconfirmed' | 'confirmed'>('idle');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const submit = (publish: () => Promise<CreateStoryState>) => {
    if (state.current !== 'idle') return;
    state.current = 'pending';
    setError(null);
    startTransition(async () => {
      let result: CreateStoryState;
      try {
        result = await publish();
      } catch {
        result = { ok: false, error: t('stories.shareUnconfirmed'), unconfirmed: true };
      }
      if (!mounted.current) return;
      if (!result.ok) {
        state.current = result.unconfirmed ? 'unconfirmed' : 'idle';
        setUnconfirmed(result.unconfirmed === true);
        setError(result.error);
        return;
      }
      state.current = 'confirmed';
      setConfirmed(true);
      // No action redirect or competing Flight revalidation: read the ordinary authorized tray.
      window.location.assign('/stories');
    });
  };
  return {
    submit,
    pending,
    error,
    unconfirmed,
    confirmed,
    locked: pending || unconfirmed || confirmed,
  };
}
