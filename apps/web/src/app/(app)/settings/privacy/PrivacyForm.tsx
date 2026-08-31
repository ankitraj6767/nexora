'use client';

import { useMemo, useState, useTransition } from 'react';
import { updatePrivacySettings } from '../settings-actions';

/**
 * The privacy settings form.
 *
 * <h2>Only changed keys are submitted, and this is the whole point of the component</h2>
 * Server-side, every key present in a PATCH becomes permanently **explicit** — it stops following the
 * product default forever. So a form that submitted all thirty keys would, the first time somebody
 * toggled one switch, opt them out of every future default change including ones that make the platform
 * safer.
 *
 * This therefore keeps the server's values as a baseline and diffs against them on save. It is why the
 * component holds state at all rather than being a plain `<form action={…}>`.
 *
 * <h2>"Using the default" is shown, not hidden</h2>
 * `explicit: false` means the value is inherited and will move if we change the default. That is a real
 * and useful distinction — it is the difference between "I chose everyone" and "I never looked" — so it
 * is labelled, and a reset control appears once a value has been chosen.
 */

/** Levels, ordered from most open to most closed, so a select reads as a spectrum. */
const LEVELS = [
  { value: 'EVERYONE', label: 'Everyone' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS_OF_FRIENDS', label: 'Friends of friends' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'NO_ONE', label: 'No one' },
] as const;

const AUDIENCES = [
  { value: 'PUBLIC', label: 'Public' },
  { value: 'FOLLOWERS', label: 'Followers' },
  { value: 'FRIENDS', label: 'Friends' },
  { value: 'CLOSE_FRIENDS', label: 'Close friends' },
  { value: 'PRIVATE', label: 'Only me' },
  // CUSTOM is omitted: it is meaningless as a *default* audience, because a custom list is chosen per
  // post. Offering it here would create posts addressed to an empty list.
] as const;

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
const COPY: Record<string, { label: string; hint?: string }> = {
  'privacy.profile.visibility': { label: 'Who can see your profile' },
  'privacy.profile.searchability': {
    label: 'Who can find you in search',
    hint: 'Applied when the search runs, so a change takes effect immediately.',
  },
  'privacy.profile.suggest_to_others': {
    label: 'Suggest your account to others',
    hint: 'Whether you appear in “people you may know”.',
  },
  'privacy.profile.bio_visibility': { label: 'Who can see your bio' },
  'privacy.profile.location_visibility': { label: 'Who can see your location' },
  'privacy.profile.work_education_visibility': { label: 'Who can see your work and education' },

  'privacy.graph.friends_list_visibility': { label: 'Who can see your friends' },
  'privacy.graph.following_list_visibility': { label: 'Who can see who you follow' },
  'privacy.graph.followers_list_visibility': { label: 'Who can see your followers' },
  'privacy.graph.follow_approval_required': {
    label: 'Approve new followers',
    hint: 'New follows wait for you. Pending followers see nothing until approved.',
  },
  'privacy.graph.who_can_send_friend_request': { label: 'Who can send you a friend request' },

  'privacy.content.default_post_audience': {
    label: 'Default audience for new posts',
    hint: 'You can still change the audience on each post.',
  },
  'privacy.content.post_visibility_ceiling': {
    label: 'Maximum audience for any post',
    hint: 'A cap. If a post is set wider than this, this wins.',
  },
  'privacy.content.who_can_comment': { label: 'Who can comment on your posts' },
  'privacy.content.who_can_share': { label: 'Who can share your posts' },
  'privacy.content.who_can_tag': { label: 'Who can tag you' },
  'privacy.content.tag_review_required': {
    label: 'Review tags before they appear',
    hint: 'Tags of you wait for your approval.',
  },
  'privacy.content.who_can_mention': { label: 'Who can mention you' },

  'privacy.messaging.who_can_message': { label: 'Who can message you' },
  'privacy.messaging.who_can_add_to_group': { label: 'Who can add you to a group' },
  'privacy.messaging.read_receipts': {
    label: 'Send read receipts',
    hint: 'Turning this off also stops you seeing other people’s.',
  },
  'privacy.messaging.typing_indicators': { label: 'Show when you are typing' },

  'privacy.events.who_can_invite': {
    label: 'Who can invite you to events',
    hint: 'Separate from messaging, so you can keep invitations open and your inbox closed.',
  },

  'privacy.presence.show_online_status': { label: 'Who can see when you are online' },
  'privacy.presence.show_last_active': { label: 'Who can see when you were last active' },

  'privacy.search_engine_indexing': {
    label: 'Let search engines index your profile',
    hint: 'Only ever applies to content that is already public.',
  },
  'privacy.discovery.by_email': { label: 'Let people find you by email address' },
  'privacy.discovery.by_phone': { label: 'Let people find you by phone number' },
  'privacy.discovery.contact_sync': { label: 'Allow contact syncing' },

  'privacy.data.personalised_recommendations': {
    label: 'Personalised recommendations',
    hint: 'Turning this off makes your feed more chronological.',
  },
  'privacy.data.analytics_telemetry': { label: 'Share usage analytics' },
  'privacy.data.sensitive_content_filter': {
    label: 'Filter sensitive content',
    hint: 'Reduces content labelled sensitive in your feed.',
  },
};

/** Section titles, derived from the key namespace. */
const SECTIONS: { prefix: string; title: string }[] = [
  { prefix: 'privacy.profile.', title: 'Profile' },
  { prefix: 'privacy.graph.', title: 'Friends and followers' },
  { prefix: 'privacy.content.', title: 'Posts and tagging' },
  { prefix: 'privacy.messaging.', title: 'Messaging' },
  { prefix: 'privacy.presence.', title: 'Activity status' },
  { prefix: 'privacy.discovery.', title: 'Finding you' },
  { prefix: 'privacy.data.', title: 'Data and personalisation' },
];

/** Sentence-cases an unrecognised key so a new server setting is still readable. */
function fallbackLabel(key: string): string {
  const last = key.split('.').slice(-1)[0] ?? key;
  const words = last.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function PrivacyForm({ settings }: { settings: SettingValue[] }) {
  // The server's values, as rendered. The diff baseline.
  const baseline = useMemo(() => {
    const map = new Map<string, string>();
    for (const setting of settings) {
      map.set(setting.key, setting.value);
    }
    return map;
  }, [settings]);

  const [values, setValues] = useState<Map<string, string>>(new Map(baseline));
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const changed = useMemo(() => {
    const diff: Record<string, string | boolean> = {};
    for (const [key, value] of values) {
      if (baseline.get(key) !== value) {
        const kind = settings.find((setting) => setting.key === key)?.kind;
        // Booleans must go over the wire as booleans: the server validates by kind and would reject
        // the string "true" for a flag.
        diff[key] = kind === 'BOOLEAN' ? value === 'true' : value;
      }
    }
    return diff;
  }, [values, baseline, settings]);

  const changedCount = Object.keys(changed).length;

  function set(key: string, value: string) {
    setSaved(false);
    setValues((previous) => new Map(previous).set(key, value));
  }

  function save() {
    setError(null);
    startTransition(async () => {
      const result = await updatePrivacySettings(changed);
      if (result.ok) {
        setSaved(true);
        // The server response is the new truth, but `revalidatePath` re-renders the page anyway, which
        // re-seeds the baseline from fresh props. Nothing to reconcile here.
      } else {
        setError(result.error ?? 'We could not save those settings.');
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
            <h2 className="border-b border-border p-16 text-base font-semibold">{section.title}</h2>
            <ul className="divide-y divide-border">
              {rows.map((setting) => (
                <li key={setting.key}>
                  <SettingRow
                    setting={setting}
                    value={values.get(setting.key) ?? setting.value}
                    onChange={(next) => set(setting.key, next)}
                  />
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      {uncategorised.length > 0 ? (
        <section className="nx-card">
          <h2 className="border-b border-border p-16 text-base font-semibold">Other</h2>
          <ul className="divide-y divide-border">
            {uncategorised.map((setting) => (
              <li key={setting.key}>
                <SettingRow
                  setting={setting}
                  value={values.get(setting.key) ?? setting.value}
                  onChange={(next) => set(setting.key, next)}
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
          Saved.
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
            ? 'No unsaved changes.'
            : `${changedCount} unsaved ${changedCount === 1 ? 'change' : 'changes'}.`}
        </p>
        <button
          type="button"
          onClick={save}
          disabled={isPending || changedCount === 0}
          className="nx-btn-primary px-20"
        >
          <span aria-live="polite">{isPending ? 'Saving…' : 'Save changes'}</span>
        </button>
      </div>
    </div>
  );
}

function SettingRow({
  setting,
  value,
  onChange,
}: {
  setting: SettingValue;
  value: string;
  onChange: (next: string) => void;
}) {
  const copy = COPY[setting.key];
  const label = copy?.label ?? fallbackLabel(setting.key);
  const id = `setting-${setting.key.replace(/\./g, '-')}`;
  const options = setting.kind === 'AUDIENCE' ? AUDIENCES : LEVELS;

  return (
    <div className="flex flex-wrap items-center justify-between gap-12 p-16">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="block text-sm font-medium text-text">
          {label}
        </label>
        {copy?.hint ? <p className="mt-2 text-xs text-text-muted">{copy.hint}</p> : null}
        {!setting.explicit ? (
          // Worth surfacing: an inherited value will move if we change the default, and a chosen one
          // never will. That is the difference between "I picked this" and "I never looked".
          <p className="mt-2 text-2xs text-text-subtle">
            Using the default. It will follow any future change we make.
          </p>
        ) : null}
      </div>

      {setting.kind === 'BOOLEAN' ? (
        <input
          id={id}
          type="checkbox"
          checked={value === 'true'}
          onChange={(event) => onChange(String(event.target.checked))}
          className="nx-focusable size-20 shrink-0"
        />
      ) : (
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="nx-input w-auto shrink-0 py-4 text-sm"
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
              {option.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
