'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { CommunityView, CommunityVisibility } from '@/lib/types';
import { visibilityExplanation, visibilityLabel } from '@/lib/communities';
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
            setError(result.error ?? 'We could not save those settings.');
          }
        });
      }}
      className="nx-card space-y-16 p-16"
    >
      <div>
        <label htmlFor="community-name" className="nx-label">
          Name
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
          Description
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
          Shown to anybody who can find this community, including people who are not members. Up to
          2000 characters.
        </p>
      </div>

      <div>
        <label htmlFor="community-category" className="nx-label">
          Category
        </label>
        <input
          id="community-category"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          maxLength={48}
          placeholder="Photography, Cricket, Kannada literature…"
          aria-describedby="category-hint"
          className="nx-input"
        />
        <p id="category-hint" className="mt-4 text-2xs text-text-subtle">
          Free text, used to group communities in discovery.
        </p>
      </div>

      <fieldset>
        <legend className="nx-label">Who can see this community</legend>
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
              ? 'Changing to Private will make this community invisible to everybody who is not a member. Links people have shared will stop working for them.'
              : `Changing from ${visibilityLabel(community.visibility)} to ${visibilityLabel(visibility)} changes what non-members can see.`}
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
            <span className="block text-sm font-medium text-text">Review join requests</span>
            <span className="block text-2xs text-text-muted">
              {approvalForced
                ? 'A private community always reviews requests, so this cannot be turned off.'
                : 'People ask to join and a moderator decides. With this off, anybody can join immediately.'}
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
            <span className="block text-sm font-medium text-text">Members can invite people</span>
            <span className="block text-2xs text-text-muted">
              With this off, only moderators can invite. Either way, an invitation still respects
              the other person&rsquo;s settings about who may contact them.
            </span>
          </span>
        </label>
      </div>

      <div className="flex items-center gap-8 border-t border-border pt-16">
        <button type="submit" disabled={isPending || !changed} className="nx-btn-primary">
          {isPending ? 'Saving…' : 'Save settings'}
        </button>
        {saved ? (
          <p aria-live="polite" className="text-xs text-text-muted">
            Saved.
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
