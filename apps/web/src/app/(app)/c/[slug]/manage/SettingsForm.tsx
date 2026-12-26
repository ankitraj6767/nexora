'use client';

import { useEffect, useRef, useState } from 'react';
import type { CommunityView, CommunityVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/communities';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  communitySettingsBase,
  communitySettingsBody,
  expectedCommunitySettings,
  sameCommunitySettings,
} from '@/lib/community-settings-receipt';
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
 * Explicit blank description/category clears the value; an omitted field leaves it unchanged.
 *
 * <h2>Private forces approval on, and the form enforces it too</h2>
 * The server refuses `approvalRequired: false` on a `PRIVATE` community with a field error. Rather than let
 * somebody submit a combination that will be rejected, selecting Private disables the switch and says why — the
 * refusal is still the authority, this just stops the form from proposing something impossible.
 */
export function SettingsForm({
  community,
  viewerId,
}: {
  community: CommunityView;
  viewerId: string;
}) {
  const t = useT();
  const [name, setName] = useState(community.name);
  const [description, setDescription] = useState(community.description ?? '');
  const [category, setCategory] = useState(community.category ?? '');
  const [visibility, setVisibility] = useState<CommunityVisibility>(community.visibility);
  const [approvalRequired, setApprovalRequired] = useState(community.approvalRequired);
  const [memberInviteEnabled, setMemberInviteEnabled] = useState(community.memberInviteEnabled);

  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [baseline, setBaseline] = useState(() => communitySettingsBase(community));
  const baselineGuard = useRef(baseline);
  const knownSources = useRef([baseline]);
  const initialScope = useRef(JSON.stringify([viewerId, community.id, community.slug]));
  const lock = useRef(false),
    terminal = useRef(false),
    mounted = useRef(false),
    retired = useRef(false);
  const activeViewer = useReactionViewer();
  if (
    activeViewer !== viewerId ||
    community.ownerId !== viewerId ||
    community.viewerRole !== 'OWNER' ||
    initialScope.current !== JSON.stringify([viewerId, community.id, community.slug])
  )
    retired.current = true;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const source = communitySettingsBase(community);
  if (sameCommunitySettings(source, baseline)) knownSources.current = [baseline];
  const stale =
    !sameCommunitySettings(source, baseline) &&
    !knownSources.current.some((known) => sameCommunitySettings(source, known));
  const frozen = isPending || unconfirmed || stale;

  // Private always reviews join requests. Mirrored here so the switch cannot propose otherwise.
  const approvalForced = visibility === 'PRIVATE';
  const effectiveApproval = approvalForced ? true : approvalRequired;

  const changed =
    name.trim() !== baseline.name ||
    description.trim() !== (baseline.description ?? '') ||
    category.trim() !== (baseline.category ?? '') ||
    visibility !== baseline.visibility ||
    effectiveApproval !== baseline.approvalRequired ||
    memberInviteEnabled !== baseline.memberInviteEnabled;

  if (retired.current) return null;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (
          !changed ||
          !name.trim() ||
          frozen ||
          lock.current ||
          terminal.current ||
          retired.current ||
          !sameCommunitySettings(baselineGuard.current, baseline)
        )
          return;
        const scope = { communityId: community.id, slug: community.slug, viewerId, base: baseline };
        const patch = {
          ...(name.trim() !== baseline.name ? { name: name.trim() } : {}),
          ...(description.trim() !== (baseline.description ?? '') ? { description } : {}),
          ...(category.trim() !== (baseline.category ?? '') ? { category } : {}),
          ...(visibility !== baseline.visibility ? { visibility } : {}),
          ...(effectiveApproval !== baseline.approvalRequired
            ? { approvalRequired: effectiveApproval }
            : {}),
          ...(memberInviteEnabled !== baseline.memberInviteEnabled ? { memberInviteEnabled } : {}),
        };
        const body = communitySettingsBody(scope, patch);
        if (!body) return;
        lock.current = true;
        setPending(true);
        setError(null);
        setSaved(false);
        void (async () => {
          try {
            const result = await updateCommunity(scope, body);
            if (!mounted.current || retired.current) return;
            if (
              result.ok &&
              result.settings &&
              sameCommunitySettings(result.settings, expectedCommunitySettings(baseline, body))
            ) {
              const next = result.settings;
              knownSources.current = [...knownSources.current.slice(-8), baseline, next];
              baselineGuard.current = next;
              setBaseline(next);
              setName(next.name);
              setDescription(next.description ?? '');
              setCategory(next.category ?? '');
              setVisibility(next.visibility);
              setApprovalRequired(next.approvalRequired);
              setMemberInviteEnabled(next.memberInviteEnabled);
              setSaved(true);
            } else if (result.ok || result.unconfirmed) {
              terminal.current = true;
              setUnconfirmed(true);
              setError(t('communityManage.settings.saveUnconfirmed'));
            } else setError(result.error ?? t('communityManage.settings.saveError'));
          } catch {
            if (mounted.current && !retired.current) {
              terminal.current = true;
              setUnconfirmed(true);
              setError(t('communityManage.settings.saveUnconfirmed'));
            }
          } finally {
            lock.current = false;
            if (mounted.current && !retired.current) setPending(false);
          }
        })();
      }}
      className="nx-card space-y-16 p-16"
    >
      <fieldset disabled={frozen} className="space-y-16 border-0 p-0">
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
          {visibility !== baseline.visibility ? (
            <p className="mt-8 rounded-md border border-warning bg-warning-subtle p-8 text-2xs text-text">
              {visibility === 'PRIVATE'
                ? t('communityManage.settings.toPrivateWarning')
                : t('communityManage.settings.visibilityChangeWarning', {
                    from: visibilityLabel(baseline.visibility),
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
      </fieldset>
      <div className="flex items-center gap-8 border-t border-border pt-16">
        <button
          type="submit"
          disabled={frozen || !changed || !name.trim()}
          className="nx-btn-primary"
        >
          {isPending ? t('common.saving') : t('communityManage.settings.save')}
        </button>
        {saved && !changed ? (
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
      {!unconfirmed && stale ? (
        <p role="alert" className="text-xs text-danger">
          {t('communityManage.settings.saveUnconfirmed')}
        </p>
      ) : null}
      {unconfirmed || stale || saved ? (
        <a
          href={`/c/${community.slug}/manage`}
          target="_blank"
          rel="noreferrer"
          className="nx-focusable text-sm underline"
        >
          {t('communityManage.settings.reviewSettings')}
        </a>
      ) : null}
    </form>
  );
}
