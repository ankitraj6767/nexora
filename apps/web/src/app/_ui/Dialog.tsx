'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '@/i18n/client';

/**
 * A modal dialog on the native `<dialog>` element.
 *
 * <h2>Why the platform element</h2>
 * `showModal()` gives, for free and correctly, the parts hand-rolled modals most often get wrong: the rest of
 * the page becomes inert (so Tab cannot escape and a screen reader cannot wander behind it), Escape closes it,
 * it renders in the top layer above every z-index, and it is announced as a dialog. What it does not do
 * reliably across browsers is put focus back where it came from, so that is done here explicitly.
 *
 * Closing always goes through `onClose`, so the parent's `open` state is the single source of truth — a
 * dialog closed by Escape and one closed by its button leave the app in the same state.
 *
 * Rendered through a portal into `<body>`, so a dialog opened from inside a `<form>` (the composer's audience
 * picker) is not *in* that form: Enter in the dialog's filter box must not submit the post.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  size = 'md',
  bare = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'full';
  /** No card chrome — for the image viewer, which draws its own. */
  bare?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      returnTo.current = document.activeElement as HTMLElement | null;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, mounted]);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) {
      return;
    }
    // `cancel` is Escape. Prevented so React state, not the browser, decides; then reported.
    const onCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    const onClosed = () => {
      // Back to the control that opened it, if it is still in the document.
      if (returnTo.current?.isConnected) {
        returnTo.current.focus();
      }
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onClosed);
    return () => {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onClosed);
    };
  }, [onClose, mounted]);

  const width =
    size === 'sm'
      ? 'max-w-[360px]'
      : size === 'lg'
        ? 'max-w-[720px]'
        : size === 'full'
          ? 'max-w-none'
          : 'max-w-[480px]';

  if (!mounted) {
    return null;
  }

  return createPortal(
    // The click handler is only for a pointer on the backdrop. Its keyboard equivalent is Escape, which the
    // <dialog> element handles natively (the `cancel` listener above), so no key handler belongs here.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      // A click on the backdrop lands on the <dialog> itself (its content is a child), which closes it.
      onClick={(event) => {
        if (event.target === ref.current) {
          onClose();
        }
      }}
      className={`bg-transparent p-0 text-text backdrop:bg-overlay ${
        size === 'full'
          ? 'm-0 h-screen max-h-none w-screen max-w-none'
          : `m-auto max-h-[85vh] w-[calc(100%-32px)] ${width}`
      }`}
    >
      {open ? (
        bare ? (
          <div className="h-full">
            <h2 id={titleId} className="sr-only">
              {title}
            </h2>
            {children}
          </div>
        ) : (
          <div className="nx-card flex max-h-[85vh] flex-col shadow-xl">
            <div className="flex items-center justify-between gap-12 border-b border-border px-16 py-12">
              <h2 id={titleId} className="text-base font-semibold text-text">
                {title}
              </h2>
              <button
                type="button"
                onClick={onClose}
                className="nx-btn-ghost min-h-0 px-8 py-4"
                aria-label={t('common.close')}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </div>
            {description ? (
              <p id={descriptionId} className="px-16 pt-12 text-xs text-text-muted">
                {description}
              </p>
            ) : null}
            <div className="min-h-0 flex-1 overflow-y-auto p-16">{children}</div>
          </div>
        )
      ) : null}
    </dialog>,
    document.body,
  );
}
