'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { renameConversation } from '../../messaging-actions';

/**
 * Renaming a group. Admins only.
 *
 * Kept as its own component because it is the one control here that is neither destructive nor a
 * toggle — it is a form with a value, and folding it into the settings block would mean either a
 * settings component that also owns text input state or a form that saves on blur. Saving a group's
 * name on blur is a bad idea: everybody in the group sees the name, so a half-typed value should not
 * be broadcast because somebody clicked away.
 */
export function GroupRename({
  conversationId,
  currentTitle,
}: {
  conversationId: string;
  currentTitle: string;
}) {
  const t = useT();
  const [title, setTitle] = useState(currentTitle);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  const unchanged = title.trim() === currentTitle.trim();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        setSaved(false);
        startTransition(async () => {
          const result = await renameConversation(conversationId, title);
          if (result.ok) {
            setSaved(true);
            router.refresh();
          } else {
            setError(result.error ?? t('messages.renameFailed'));
          }
        });
      }}
      className="nx-card space-y-8 p-16"
    >
      <label htmlFor="group-name" className="nx-label">
        {t('messages.groupName')}
      </label>
      <input
        id="group-name"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
          setSaved(false);
        }}
        maxLength={120}
        aria-describedby="group-name-hint"
        className="nx-input"
      />
      <p id="group-name-hint" className="text-2xs text-text-subtle">
        {t('messages.groupNameHint')}
      </p>

      <div className="flex items-center gap-8">
        <button
          type="submit"
          disabled={isPending || unchanged || title.trim() === ''}
          className="nx-btn-primary px-16"
        >
          {isPending ? t('common.saving') : t('messages.saveName')}
        </button>

        {/*
          aria-live so the confirmation is announced. A silent success on a form whose only visible
          change is a button returning to its resting state is indistinguishable from nothing happening.
        */}
        {saved ? (
          <p aria-live="polite" className="text-xs text-text-muted">
            {t('common.saved')}
          </p>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}
