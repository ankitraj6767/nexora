'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import type { ActionResult } from '@/lib/action-result';

/**
 * A button that asks before it acts.
 *
 * <h2>A native `<dialog>`, opened with `showModal()`</h2>
 * The browser supplies the parts a hand-rolled modal gets wrong: focus moves into the dialogue and is
 * trapped there, Escape closes it, the rest of the page is inert to pointer and assistive technology, and
 * focus returns to the trigger on close. No dependency, and nothing to re-implement per screen.
 *
 * <h2>The dialogue restates the consequence, not the button label</h2>
 * "Are you sure?" is the confirmation people learn to dismiss. The `children` are the specific
 * consequence — which account, which session, which state — because a reviewer who reads "end every
 * session for @someone, including theirs" is being asked a question they can actually answer.
 *
 * <h2>Where the confirmation lives, and where it deliberately does not</h2>
 * On actions that change somebody else's access or standing. Not on releasing a case, which is the
 * reversible direction — see `ReleaseButton` for why friction there points the wrong way.
 */
export function ConfirmButton({
  label,
  title,
  confirmLabel,
  tone = 'danger',
  disabled = false,
  pendingLabel = 'Working…',
  onConfirm,
  children,
}: {
  label: string;
  title: string;
  confirmLabel: string;
  tone?: 'danger' | 'primary' | 'secondary';
  disabled?: boolean;
  pendingLabel?: string;
  /** Runs after the reviewer confirms. The dialogue stays open, disabled, until it settles. */
  onConfirm: () => Promise<void>;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const headingId = useId();
  const bodyId = useId();
  const triggerClass =
    tone === 'danger'
      ? 'nx-btn-danger'
      : tone === 'primary'
        ? 'nx-btn-primary'
        : 'nx-btn-secondary';

  return (
    <>
      <button
        type="button"
        className={triggerClass}
        disabled={disabled || pending}
        onClick={() => dialog.current?.showModal()}
      >
        {pending ? pendingLabel : label}
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={headingId}
        aria-describedby={bodyId}
        className="nx-card w-full max-w-prose p-0 text-text backdrop:bg-[rgb(0_0_0/0.45)]"
        onCancel={(event) => {
          // Escape while the request is in flight would close a dialogue whose action is still running,
          // and the reviewer would lose sight of whether it worked.
          if (pending) {
            event.preventDefault();
          }
        }}
      >
        <div className="p-16">
          <h2 id={headingId} className="text-base font-semibold">
            {title}
          </h2>
          <div id={bodyId} className="mt-8 space-y-8 text-sm text-text-muted">
            {children}
          </div>
          <div className="mt-16 flex flex-wrap justify-end gap-8">
            {/* Cancel first in DOM order, so it is what receives initial focus. The safe answer is the
                one a stray Enter press gives. */}
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={pending}
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <button
              type="button"
              className={tone === 'danger' ? 'nx-btn-danger' : 'nx-btn-primary'}
              disabled={pending}
              onClick={async () => {
                setPending(true);
                try {
                  await onConfirm();
                } finally {
                  setPending(false);
                  dialog.current?.close();
                }
              }}
            >
              {pending ? pendingLabel : confirmLabel}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}

/**
 * Result feedback for a console action.
 *
 * `role="alert"` on failure and `role="status"` on success: an alert interrupts, which is right for
 * something that did not happen, and a status does not, which is right for something that did.
 */
export function Feedback({ result }: { result: ActionResult | null }) {
  if (!result) {
    return null;
  }
  if (result.success) {
    return (
      <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
        {result.success}
      </p>
    );
  }
  if (result.error) {
    return (
      <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
        {result.error}
      </p>
    );
  }
  return null;
}
