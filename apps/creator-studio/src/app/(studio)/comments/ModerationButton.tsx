'use client';

import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import type { ModerationState } from './actions';

type Gate = { locked: boolean; acquire: () => boolean; release: () => void };
const RowGate = createContext<Gate | null>(null);
/** A row can perform only one mutation at a time, and an accepted or ambiguous write requires fresh read. */
export function ModerationGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const active = useRef(false);
  const [locked, setLocked] = useState(false);
  return (
    <RowGate.Provider
      value={{
        locked,
        acquire: () => {
          if (active.current) return false;
          active.current = true;
          setLocked(true);
          return true;
        },
        release: () => {
          active.current = false;
          setLocked(false);
        },
      }}
    >
      <div className={className}>{children}</div>
    </RowGate.Provider>
  );
}

export function ModerationButton({
  action,
  fields,
  label,
  pendingLabel,
  confirm,
  variant = 'ghost',
}: {
  action: (previous: ModerationState, formData: FormData) => Promise<ModerationState>;
  fields: Record<string, string>;
  label: string;
  pendingLabel: string;
  confirm?: string;
  variant?: 'ghost' | 'primary' | 'danger';
}) {
  const [state, setState] = useState<ModerationState>({});
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const ownGate = useRef(false);
  const group = useContext(RowGate);
  const buttonClass =
    variant === 'primary'
      ? 'nx-btn-primary px-12 text-xs'
      : variant === 'danger'
        ? 'nx-btn-danger px-12 text-xs'
        : 'nx-btn-ghost px-8 text-xs';
  async function run() {
    if (ownGate.current || (group && !group.acquire())) return;
    ownGate.current = true;
    setPending(true);
    setState({});
    let result: ModerationState;
    try {
      const data = new FormData();
      for (const [name, value] of Object.entries(fields)) data.set(name, value);
      result = await action({}, data);
    } catch {
      result = {
        error:
          'The requested change could not be confirmed. Refresh to check the current state before trying again.',
        check: true,
      };
    }
    setState(result);
    setPending(false);
    setConfirming(false);
    if (!result.done && !result.check) {
      ownGate.current = false;
      group?.release();
    }
  }
  if (state.done || state.check) {
    return (
      <span className="flex flex-wrap items-center gap-8">
        {state.done ? (
          <span className="text-xs text-success" role="status">
            {state.done}
          </span>
        ) : (
          <span role="alert" className="text-xs text-danger">
            {state.error}
          </span>
        )}
        <button
          type="button"
          className="nx-btn-secondary text-xs"
          onClick={() => window.location.reload()}
        >
          {state.done ? 'Refresh comments' : 'Check current state'}
        </button>
      </span>
    );
  }
  const disabled = pending || Boolean(group?.locked);
  if (confirm && !confirming) {
    return (
      <span className="flex items-center gap-8">
        {state.error && (
          <span role="alert" className="text-xs text-danger">
            {state.error}
          </span>
        )}
        <button
          type="button"
          className={buttonClass}
          disabled={disabled}
          onClick={() => {
            if (!ownGate.current) setConfirming(true);
          }}
        >
          {label}
        </button>
      </span>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-8"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      {confirm && <span className="text-xs text-text-muted">{confirm}</span>}
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
      <button
        type="submit"
        className={confirm && variant !== 'primary' ? 'nx-btn-danger px-12 text-xs' : buttonClass}
        disabled={disabled}
      >
        {pending ? pendingLabel : confirm ? 'Confirm' : label}
      </button>
      {confirm && (
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          disabled={disabled}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </button>
      )}
    </form>
  );
}
