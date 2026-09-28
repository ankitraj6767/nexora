'use client';

import { useState, useTransition } from 'react';
import type { CommunityVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/communities';
import { useT } from '@/i18n/client';
import { createCommunity } from '../community-actions';

const VISIBILITIES: CommunityVisibility[] = ['PUBLIC', 'RESTRICTED', 'PRIVATE'];

/**
 * The community creation form.
 *
 * <h2>The slug is validated, not repaired</h2>
 * The server enforces `^[a-z0-9][a-z0-9_-]{1,58}[a-z0-9]$` and **rejects** a violation rather than normalising it,
 * on the reasoning that a silently corrected address is one somebody has already shared. So this form mirrors the
 * rule in a `pattern` attribute for immediate feedback and does not transform what was typed — it would be worse
 * for the client to invent a slug the server never saw than for the server to refuse one.
 *
 * The address is also permanent, which is stated before the field rather than discovered on the settings page
 * later.
 *
 * <h2>Private forces approval on</h2>
 * The server does this at creation regardless of what is sent. Mirrored here so the switch never shows a state
 * the community will not actually have.
 */
export function CreateCommunityForm() {
  const t = useT();
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [visibility, setVisibility] = useState<CommunityVisibility>('PUBLIC');
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [memberInviteEnabled, setMemberInviteEnabled] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const approvalForced = visibility === 'PRIVATE';
  const effectiveApproval = approvalForced ? true : approvalRequired;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (isPending) {
          return;
        }
        setError(null);
        startTransition(async () => {
          // Redirects to the new community on success, so a returned result only ever means failure.
          const result = await createCommunity({
            slug,
            name,
            description,
            visibility,
            category,
            approvalRequired: effectiveApproval,
            memberInviteEnabled,
          });
          setError(result.error ?? t('communities.new.error'));
        });
      }}
      className="space-y-16"
    >
      <div className="nx-card space-y-16 p-16">
        <div>
          <label htmlFor="new-name" className="nx-label">
            {t('communityManage.settings.name')}
          </label>
          <input
            id="new-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            required
            placeholder={t('communities.new.namePlaceholder')}
            className="nx-input"
          />
        </div>

        <div>
          <label htmlFor="new-slug" className="nx-label">
            {t('communityManage.address')}
          </label>
          <div className="flex items-center gap-4">
            <span aria-hidden="true" className="text-sm text-text-subtle">
              @
            </span>
            <input
              id="new-slug"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              minLength={3}
              maxLength={60}
              required
              // Mirrors the server's rule exactly. Lower-case only, must start and end alphanumeric, and may
              // contain hyphens and underscores between.
              pattern="[a-z0-9][a-z0-9_\-]{1,58}[a-z0-9]"
              placeholder="bengaluru-cyclists"
              autoComplete="off"
              aria-describedby="slug-hint"
              className="nx-input font-mono"
            />
          </div>
          <p id="slug-hint" className="mt-4 text-2xs text-text-subtle">
            {t('communities.new.slugHint')}
          </p>
        </div>

        <div>
          <label htmlFor="new-description" className="nx-label">
            {t('communities.new.description')}
          </label>
          <textarea
            id="new-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            rows={4}
            maxLength={2000}
            aria-describedby="new-description-hint"
            className="nx-input resize-none"
          />
          <p id="new-description-hint" className="mt-4 text-2xs text-text-subtle">
            {t('communities.new.descriptionHint')}
          </p>
        </div>

        <div>
          <label htmlFor="new-category" className="nx-label">
            {t('communities.new.category')}
          </label>
          <input
            id="new-category"
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            maxLength={48}
            placeholder={t('communities.new.categoryPlaceholder')}
            className="nx-input"
          />
        </div>
      </div>

      <fieldset className="nx-card space-y-8 p-16">
        <legend className="nx-label">{t('communities.new.visibilityLegend')}</legend>
        {VISIBILITIES.map((option) => (
          <label
            key={option}
            className="flex cursor-pointer items-start gap-8 rounded-md border border-border p-12 transition-colors duration-fast hover:bg-surface-hover"
          >
            <input
              type="radio"
              name="visibility"
              value={option}
              checked={visibility === option}
              onChange={() => setVisibility(option)}
              className="nx-focusable mt-2 size-16 shrink-0 accent-accent"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-text">{visibilityLabel(option)}</span>
              <span className="block text-2xs text-text-muted">
                {visibilityExplanation(option)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="nx-card space-y-8 p-16">
        <label className="flex cursor-pointer items-start gap-8">
          <input
            type="checkbox"
            checked={effectiveApproval}
            disabled={approvalForced}
            onChange={(event) => setApprovalRequired(event.target.checked)}
            className="nx-focusable mt-2 size-16 shrink-0 rounded-sm accent-accent"
          />
          <span>
            <span className="block text-sm font-medium text-text">
              {t('communityManage.settings.reviewRequests')}
            </span>
            <span className="block text-2xs text-text-muted">
              {approvalForced ? t('communities.new.reviewForced') : t('communities.new.reviewHelp')}
            </span>
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-8">
          <input
            type="checkbox"
            checked={memberInviteEnabled}
            onChange={(event) => setMemberInviteEnabled(event.target.checked)}
            className="nx-focusable mt-2 size-16 shrink-0 rounded-sm accent-accent"
          />
          <span>
            <span className="block text-sm font-medium text-text">
              {t('communityManage.settings.memberInvites')}
            </span>
            <span className="block text-2xs text-text-muted">
              {t('communities.new.memberInvitesHelp')}
            </span>
          </span>
        </label>
      </div>

      <div className="flex items-center gap-8">
        <button
          type="submit"
          disabled={isPending || name.trim() === '' || slug.trim() === ''}
          className="nx-btn-primary"
        >
          {isPending ? t('communities.new.creating') : t('communities.new.submit')}
        </button>
        <p className="text-2xs text-text-subtle">{t('communities.new.ownerNote')}</p>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}
