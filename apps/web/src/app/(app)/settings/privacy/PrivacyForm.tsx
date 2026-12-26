'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useAnalytics } from '@/app/_analytics/AnalyticsProvider';
import type { MessageKey } from '@/i18n/translate';
import { updatePrivacySettings } from '../settings-actions';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';

/**
 * The privacy settings form.
 *
 * <h2>Only changed keys are submitted, and this is the whole point of the component</h2>
 * Server-side, every key present in a PATCH becomes permanently **explicit** — it stops following the
 * product default forever. So a form that submitted all thirty keys would, the first time somebody
 * toggled one switch, opt them out of every future default change including ones that make the platform
 * safer.
 *
 * This therefore keeps a draft of deliberate edits only and displays the latest server value for
 * everything else. A refreshed default must never be sent back as a user choice.
 *
 * <h2>"Using the default" is shown, not hidden</h2>
 * `explicit: false` means the value is inherited and will move if we change the default. That is a real
 * and useful distinction — it is the difference between "I chose everyone" and "I never looked" — so it
 * is labelled. An inherited value is never submitted as an explicit override merely by opening the form.
 */

/** Levels, ordered from most open to most closed, so a select reads as a spectrum. */
const LEVELS = [
  { value: 'EVERYONE', label: 'privacySettings.level.EVERYONE' },
  { value: 'FOLLOWERS', label: 'privacySettings.level.FOLLOWERS' },
  { value: 'FRIENDS_OF_FRIENDS', label: 'privacySettings.level.FRIENDS_OF_FRIENDS' },
  { value: 'FRIENDS', label: 'privacySettings.level.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'privacySettings.level.CLOSE_FRIENDS' },
  { value: 'NO_ONE', label: 'privacySettings.level.NO_ONE' },
] as const satisfies readonly { value: string; label: MessageKey }[];

const AUDIENCES = [
  { value: 'PUBLIC', label: 'privacySettings.audience.PUBLIC' },
  { value: 'FOLLOWERS', label: 'privacySettings.level.FOLLOWERS' },
  { value: 'FRIENDS', label: 'privacySettings.level.FRIENDS' },
  { value: 'CLOSE_FRIENDS', label: 'privacySettings.level.CLOSE_FRIENDS' },
  { value: 'PRIVATE', label: 'privacySettings.audience.PRIVATE' },
  // CUSTOM is omitted: it is meaningless as a *default* audience, because a custom list is chosen per
  // post. Offering it here would create posts addressed to an empty list.
] as const satisfies readonly { value: string; label: MessageKey }[];

interface SettingValue {
  key: string;
  kind: 'LEVEL' | 'AUDIENCE' | 'BOOLEAN';
  value: string;
  defaultValue: string;
  explicit: boolean;
}

/**
 * Human copy per setting key.
 *
 * Keys absent from this map still render, with a label derived from the key. That fallback is deliberate:
 * a privacy setting the server offers and the client hides is an option the user cannot know exists.
 */
const COPY: Record<string, { label: MessageKey; hint?: MessageKey }> = {
  'privacy.profile.visibility': { label: 'privacySettings.copy.profile_visibility.label' },
  'privacy.profile.searchability': {
    label: 'privacySettings.copy.profile_searchability.label',
    hint: 'privacySettings.copy.profile_searchability.hint',
  },
  'privacy.profile.suggest_to_others': {
    label: 'privacySettings.copy.profile_suggest_to_others.label',
    hint: 'privacySettings.copy.profile_suggest_to_others.hint',
  },
  'privacy.profile.bio_visibility': { label: 'privacySettings.copy.profile_bio_visibility.label' },
  'privacy.profile.location_visibility': {
    label: 'privacySettings.copy.profile_location_visibility.label',
  },
  'privacy.profile.work_education_visibility': {
    label: 'privacySettings.copy.profile_work_education_visibility.label',
  },
  'privacy.profile.communities_visibility': {
    label: 'privacySettings.copy.profile_communities_visibility.label',
    hint: 'privacySettings.copy.profile_communities_visibility.hint',
  },
  'privacy.profile.birthday_visibility': {
    label: 'privacySettings.copy.profile_birthday_visibility.label',
    hint: 'privacySettings.copy.profile_birthday_visibility.hint',
  },
  'privacy.graph.friends_list_visibility': {
    label: 'privacySettings.copy.graph_friends_list_visibility.label',
  },
  'privacy.graph.following_list_visibility': {
    label: 'privacySettings.copy.graph_following_list_visibility.label',
  },
  'privacy.graph.followers_list_visibility': {
    label: 'privacySettings.copy.graph_followers_list_visibility.label',
  },
  'privacy.graph.follow_approval_required': {
    label: 'privacySettings.copy.graph_follow_approval_required.label',
    hint: 'privacySettings.copy.graph_follow_approval_required.hint',
  },
  'privacy.graph.who_can_send_friend_request': {
    label: 'privacySettings.copy.graph_who_can_send_friend_request.label',
  },
  'privacy.content.default_post_audience': {
    label: 'privacySettings.copy.content_default_post_audience.label',
    hint: 'privacySettings.copy.content_default_post_audience.hint',
  },
  'privacy.content.post_visibility_ceiling': {
    label: 'privacySettings.copy.content_post_visibility_ceiling.label',
    hint: 'privacySettings.copy.content_post_visibility_ceiling.hint',
  },
  'privacy.content.who_can_comment': {
    label: 'privacySettings.copy.content_who_can_comment.label',
  },
  'privacy.content.who_can_share': { label: 'privacySettings.copy.content_who_can_share.label' },
  'privacy.content.who_can_tag': { label: 'privacySettings.copy.content_who_can_tag.label' },
  'privacy.content.tag_review_required': {
    label: 'privacySettings.copy.content_tag_review_required.label',
    hint: 'privacySettings.copy.content_tag_review_required.hint',
  },
  'privacy.content.who_can_mention': {
    label: 'privacySettings.copy.content_who_can_mention.label',
  },
  'privacy.messaging.who_can_message': {
    label: 'privacySettings.copy.messaging_who_can_message.label',
  },
  'privacy.messaging.who_can_add_to_group': {
    label: 'privacySettings.copy.messaging_who_can_add_to_group.label',
  },
  'privacy.messaging.read_receipts': {
    label: 'privacySettings.copy.messaging_read_receipts.label',
    hint: 'privacySettings.copy.messaging_read_receipts.hint',
  },
  'privacy.messaging.typing_indicators': {
    label: 'privacySettings.copy.messaging_typing_indicators.label',
  },
  'privacy.events.who_can_invite': {
    label: 'privacySettings.copy.events_who_can_invite.label',
    hint: 'privacySettings.copy.events_who_can_invite.hint',
  },
  'privacy.presence.show_online_status': {
    label: 'privacySettings.copy.presence_show_online_status.label',
  },
  'privacy.presence.show_last_active': {
    label: 'privacySettings.copy.presence_show_last_active.label',
  },
  'privacy.search_engine_indexing': {
    label: 'privacySettings.copy.search_engine_indexing.label',
    hint: 'privacySettings.copy.search_engine_indexing.hint',
  },
  'privacy.discovery.by_email': { label: 'privacySettings.copy.discovery_by_email.label' },
  'privacy.discovery.by_phone': { label: 'privacySettings.copy.discovery_by_phone.label' },
  'privacy.discovery.contact_sync': { label: 'privacySettings.copy.discovery_contact_sync.label' },
  'privacy.data.personalised_recommendations': {
    label: 'privacySettings.copy.data_personalised_recommendations.label',
    hint: 'privacySettings.copy.data_personalised_recommendations.hint',
  },
  'privacy.data.analytics_telemetry': {
    label: 'privacySettings.copy.data_analytics_telemetry.label',
  },
  'privacy.data.sensitive_content_filter': {
    label: 'privacySettings.copy.data_sensitive_content_filter.label',
    hint: 'privacySettings.copy.data_sensitive_content_filter.hint',
  },
};

/** Section titles, derived from the key namespace. */
const SECTIONS: { prefix: string; title: MessageKey }[] = [
  { prefix: 'privacy.profile.', title: 'privacySettings.section.profile' },
  { prefix: 'privacy.graph.', title: 'privacySettings.section.graph' },
  { prefix: 'privacy.content.', title: 'privacySettings.section.content' },
  { prefix: 'privacy.messaging.', title: 'privacySettings.section.messaging' },
  { prefix: 'privacy.presence.', title: 'privacySettings.section.presence' },
  { prefix: 'privacy.discovery.', title: 'privacySettings.section.discovery' },
  { prefix: 'privacy.data.', title: 'privacySettings.section.data' },
];

/**
 * Settings the server forces for a 13–17 account (`PrivacySetting#minorForcedValue`): shown, but not editable, with
 * the reason, because the server refuses any change (`MINOR_LOCKED`).
 */
const MINOR_LOCKED = new Set(['privacy.profile.birthday_visibility']);

/** Sentence-cases an unrecognised key so a new server setting is still readable. */
function fallbackLabel(key: string): string {
  const last = key.split('.').slice(-1)[0] ?? key;
  const words = last.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function PrivacyForm({
  userId,
  binding,
  settings,
  minor = false,
}: {
  userId: string;
  binding: string;
  settings: SettingValue[];
  /** A 13–17 account: settings in {@link MINOR_LOCKED} render read-only. */
  minor?: boolean;
}) {
  const t = useT();
  const { withdrawAnalytics } = useAnalytics();
  const [draft, setDraft] = useState(() => new Map<string, Pick<SettingValue, 'kind' | 'value'>>());
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const draftRevision = useRef(0);
  const active = useRef(false);
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  const retired = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, [userId, binding]);
  const isLocked = (setting: SettingValue) => minor && MINOR_LOCKED.has(setting.key);

  // A revalidated page keeps this component mounted. Drop drafts that have converged or no longer
  // apply to a current editable row; otherwise they could resurface on the next read.
  const edits = new Map<string, Pick<SettingValue, 'kind' | 'value'>>();
  for (const setting of settings) {
    const edit = draft.get(setting.key);
    if (edit?.kind === setting.kind && edit.value !== setting.value && !isLocked(setting)) {
      edits.set(setting.key, edit);
    }
  }
  if (edits.size !== draft.size) setDraft(edits);

  const changedCount = edits.size;

  function set(setting: SettingValue, value: string) {
    if (!mounted.current || isLocked(setting) || retired.current) return;
    draftRevision.current += 1;
    setSaved(false);
    setDraft((previous) => {
      const next = new Map(previous);
      if (value === setting.value) next.delete(setting.key);
      else next.set(setting.key, { kind: setting.kind, value });
      return next;
    });
  }

  function save() {
    if (edits.size === 0 || isPending || active.current || !mounted.current || retired.current)
      return;
    const submittedRevision = draftRevision.current;
    const changed = Object.fromEntries(
      [...edits].map(([key, { kind, value }]) => [
        key,
        kind === 'BOOLEAN' ? value === 'true' : value,
      ]),
    );
    // The person deliberately chose to stop analytics. Stop this document's queue now,
    // even if the save receipt is lost; authoritative consent is read in a fresh document.
    if (changed['privacy.data.analytics_telemetry'] === false) withdrawAnalytics();
    active.current = true;
    const href = window.location.href;
    const alive = () => mounted.current && window.location.href === href;
    const uncertain = () => {
      retired.current = true;
      setUnconfirmed(true);
      setError(t('privacySettings.saveUnconfirmed'));
    };
    setError(null);
    setSaved(false);
    startTransition(async () => {
      try {
        const result = await updatePrivacySettings(userId, binding, changed);
        if (!alive()) return;
        if (result.ok) {
          const own = await verifyCurrentStepUpScope(userId, binding);
          if (!alive()) return;
          if (!own.ok) {
            uncertain();
            return;
          }
          if (draftRevision.current === submittedRevision) setSaved(true);
        } else if (result.code === 'PRIVACY_SAVE_UNCONFIRMED') uncertain();
        else setError(result.error ?? t('privacySettings.saveFailed'));
      } catch {
        if (alive()) uncertain();
      } finally {
        active.current = false;
      }
    });
  }

  // Anything whose namespace is not in SECTIONS still has to appear somewhere.
  const uncategorised = settings.filter(
    (setting) => !SECTIONS.some((section) => setting.key.startsWith(section.prefix)),
  );

  return (
    <div className="space-y-16">
      {SECTIONS.map((section) => {
        const rows = settings.filter((setting) => setting.key.startsWith(section.prefix));
        if (rows.length === 0) {
          return null;
        }
        return (
          <section key={section.prefix} className="nx-card">
            <h2 className="border-b border-border p-16 text-base font-semibold">
              {t(section.title)}
            </h2>
            <ul className="divide-y divide-border">
              {rows.map((setting) => (
                <li key={setting.key}>
                  <SettingRow
                    setting={setting}
                    value={edits.get(setting.key)?.value ?? setting.value}
                    onChange={(next) => set(setting, next)}
                    locked={isLocked(setting)}
                    disabled={!ready || unconfirmed}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      {uncategorised.length > 0 ? (
        <section className="nx-card">
          <h2 className="border-b border-border p-16 text-base font-semibold">
            {t('privacySettings.section.misc')}
          </h2>
          <ul className="divide-y divide-border">
            {uncategorised.map((setting) => (
              <li key={setting.key}>
                <SettingRow
                  setting={setting}
                  value={edits.get(setting.key)?.value ?? setting.value}
                  onChange={(next) => set(setting, next)}
                  locked={isLocked(setting)}
                  disabled={!ready || unconfirmed}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      {saved ? (
        <p aria-live="polite" className="text-sm text-success">
          {t('common.saved')}
        </p>
      ) : null}

      {/*
        A sticky save bar rather than saving on every toggle. Thirty settings saved individually is
        thirty requests and thirty audit rows, and a half-applied set of privacy changes is worse than
        an unapplied one. The count makes it explicit what is pending.
      */}
      <div className="sticky bottom-0 flex items-center justify-between gap-8 border-t border-border bg-surface/95 p-16 backdrop-blur">
        <p aria-live="polite" className="text-xs text-text-muted">
          {changedCount === 0
            ? t('privacySettings.noUnsaved')
            : t('privacySettings.unsaved', { count: changedCount })}
        </p>
        <button
          type="button"
          onClick={save}
          disabled={!ready || isPending || unconfirmed || changedCount === 0}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">
            {isPending ? t('common.saving') : t('privacySettings.saveChanges')}
          </span>
        </button>
        {unconfirmed ? (
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => window.location.reload()}
          >
            {t('security.totp.reloadSettings')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SettingRow({
  setting,
  value,
  onChange,
  locked = false,
  disabled = false,
}: {
  setting: SettingValue;
  value: string;
  onChange: (next: string) => void;
  /** Forced for this account; shown with the reason and not editable. */
  locked?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const copy = COPY[setting.key];
  const label = copy ? t(copy.label) : fallbackLabel(setting.key);
  const id = useId();
  const hintId = copy?.hint ? `${id}-hint` : undefined;
  const lockedId = locked ? `${id}-locked` : undefined;
  const defaultId = setting.explicit ? undefined : `${id}-default`;
  const describedBy = [hintId, lockedId, defaultId].filter(Boolean).join(' ') || undefined;
  const options = setting.kind === 'AUDIENCE' ? AUDIENCES : LEVELS;

  return (
    <div className="flex flex-wrap items-center justify-between gap-12 p-16">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium text-text">
          {label}
        </label>
        {copy?.hint ? (
          <p id={hintId} className="mt-2 text-xs text-text-muted">
            {t(copy.hint)}
          </p>
        ) : null}
        {locked ? (
          <p id={lockedId} className="mt-2 text-xs text-text-muted">
            {t('settings.profilePage.birthday.minorLocked')}
          </p>
        ) : null}
        {!setting.explicit ? (
          // Worth surfacing: an inherited value will move if we change the default, and a chosen one
          // never will. That is the difference between "I picked this" and "I never looked".
          <p id={defaultId} className="mt-2 text-2xs text-text-subtle">
            {t('privacySettings.usingDefault')}
          </p>
        ) : null}
      </div>

      {setting.kind === 'BOOLEAN' ? (
        <input
          id={id}
          type="checkbox"
          aria-describedby={describedBy}
          checked={value === 'true'}
          disabled={locked || disabled}
          onChange={(event) => onChange(String(event.target.checked))}
          className="nx-focusable size-20 shrink-0"
        />
      ) : (
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="nx-input w-auto shrink-0 py-4 text-sm"
          disabled={locked || disabled}
          aria-describedby={describedBy}
        >
          {/*
            An unrecognised server value is added as an option rather than silently reset. Without this,
            rendering a value the client does not know about would show the select on its first entry and
            saving would quietly change the setting to something the user never chose.
          */}
          {!options.some((option) => option.value === value) ? (
            <option value={value}>{value}</option>
          ) : null}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.label)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
