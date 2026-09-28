'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityView, CommunityVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/communities';
import { useT } from '@/i18n/client';
import { updateCommunity } from '../../../communities/community-actions';

const VISIBILITIES: CommunityVisibility[] = ['PUBLIC', 'RESTRICTED', 'PRIVATE'];

/**
 * Name, description, category, visibility and the two membership switches.
 *
 * <h2>Only changed fields are sent</h2>
 * The PATCH treats absent as "leave it alone" and never as "clear it", so sending the whole form back would be
 * harmless but misleading — and would make it impossible to tell from a request log what the owner actually
 * touched. The diff is computed against the values this page rendered.
 *
 * There is a real consequence of that contract worth knowing: **a description cannot be cleared** through this
 * endpoint. Emptying the box sets it to an empty string, which is a different thing from unset. The hint says so
 * rather than letting somebody discover it.
 *
 * <h2>Private forces approval on, and the form enforces it too</h2>
 * The server refuses `approvalRequired: false` on a `PRIVATE` community with a field error. Rather than let
 * somebody submit a combination that will be rejected, selecting Private disables the switch and says why — the
 * refusal is still the authority, this just stops the form from proposing something impossible.
 */
export function SettingsForm({ community }: { community: CommunityView }) {
  const t = useT();
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description ?? '');
  const [category, setCategory] = useState(community.category ?? '');
  const [visibility, setVisibility] = useState<CommunityVisibility>(community.visibility);
  const [approvalRequired, setApprovalRequired] = useState(community.approvalRequired);
  const [memberInviteEnabled, setMemberInviteEnabled] = useState(community.memberInviteEnabled);

  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const router = useRouter();

  // Private always reviews join requests. Mirrored here so the switch cannot propose otherwise.
  const approvalForced = visibility === 'PRIVATE';
  const effectiveApproval = approvalForced ? true : approvalRequired;

  const changed =
    name.trim() !== community.name ||
    description !== (community.description ?? '') ||
    category !== (community.category ?? '') ||
    visibility !== community.visibility ||
    effectiveApproval !== community.approvalRequired ||
    memberInviteEnabled !== community.memberInviteEnabled;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        setSaved(false);
        startTransition(async () => {
          // Only what actually differs. See the class comment.
          const result = await updateCommunity(community.id, community.slug, {
            ...(name.trim() !== community.name ? { name: name.trim() } : {}),
            ...(description !== (community.description ?? '') ? { description } : {}),
            ...(category !== (community.category ?? '') ? { category } : {}),
            ...(visibility !== community.visibility ? { visibility } : {}),
            ...(effectiveApproval !== community.approvalRequired
              ? { approvalRequired: effectiveApproval }
              : {}),
            ...(memberInviteEnabled !== community.memberInviteEnabled
              ? { memberInviteEnabled }
              : {}),
          });
          if (result.ok) {
            setSaved(true);
            router.refresh();
          } else {
            setError(result.error ?? t('communityManage.settings.saveError'));
          }
        });
      }}
      className="nx-card space-y-16 p-16"
    >
      <div>
        <label htmlFor="community-name" className="nx-label">
          {t('communityManage.settings.name')}
        </label>
        <input
          id="community-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={120}
          required
          className="nx-input"
        />
      </div>

      <div>
        <label htmlFor="community-description" className="nx-label">
          {t('communityManage.settings.description')}
        </label>
        <textarea
          id="community-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={4}
          maxLength={2000}
          aria-describedby="description-hint"
          className="nx-input resize-none"
        />
        <p id="description-hint" className="mt-4 text-2xs text-text-subtle">
          {t('communityManage.settings.descriptionHint')}
        </p>
      </div>

      <div>
        <label htmlFor="community-category" className="nx-label">
          {t('communityManage.settings.category')}
        </label>
        <input
          id="community-category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          maxLength={48}
          placeholder={t('communityManage.settings.categoryPlaceholder')}
          aria-describedby="category-hint"
          className="nx-input"
        />
        <p id="category-hint" className="mt-4 text-2xs text-text-subtle">
          {t('communityManage.settings.categoryHint')}
        </p>
      </div>

      <fieldset>
        <legend className="nx-label">{t('communityManage.settings.visibilityLegend')}</legend>
        <div className="space-y-8">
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
                <span className="block text-sm font-medium text-text">
                  {visibilityLabel(option)}
                </span>
                <span className="block text-2xs text-text-muted">
                  {visibilityExplanation(option)}
                </span>
              </span>
            </label>
          ))}
        </div>

        {/*
          Warned rather than blocked. Narrowing visibility is legitimate and sometimes urgent, but it changes what
          existing non-members can see — and going to Private makes the community vanish for them entirely, which
          is a large enough consequence to name before the save rather than after.
        */}
        {visibility !== community.visibility ? (
          <p className="mt-8 rounded-md border border-warning bg-warning-subtle p-8 text-2xs text-text">
            {visibility === 'PRIVATE'
              ? t('communityManage.settings.toPrivateWarning')
              : t('communityManage.settings.visibilityChangeWarning', {
                  from: visibilityLabel(community.visibility),
                  to: visibilityLabel(visibility),
                })}
          </p>
        ) : null}
      </fieldset>

      <div className="space-y-8">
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
              {approvalForced
                ? t('communityManage.settings.reviewForced')
                : t('communityManage.settings.reviewHelp')}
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
              {t('communityManage.settings.memberInvitesHelp')}
            </span>
          </span>
        </label>
      </div>

      <div className="flex items-center gap-8 border-t border-border pt-16">
        <button type="submit" disabled={isPending || !changed} className="nx-btn-primary">
          {isPending ? t('common.saving') : t('communityManage.settings.save')}
        </button>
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
