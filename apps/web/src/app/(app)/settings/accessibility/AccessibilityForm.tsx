'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  AccessibilityPreferences,
  ContrastChoice,
  MotionChoice,
  TextSizeChoice,
} from '@/lib/accessibility';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { saveAccessibilityPreference } from '@/lib/device-preference-client';

type Key = keyof AccessibilityPreferences;

/** The `<html>` attribute each preference drives, and the value that means "no attribute". */
const ATTRIBUTE: Record<Key, { name: string; none: string }> = {
  motion: { name: 'data-motion', none: 'system' },
  textSize: { name: 'data-text-size', none: 'default' },
  contrast: { name: 'data-contrast', none: 'system' },
};

const GROUPS: {
  key: Key;
  legend: MessageKey;
  options: { value: string; label: MessageKey; description: MessageKey }[];
}[] = [
  {
    key: 'motion',
    legend: 'a11y.motion',
    options: [
      {
        value: 'system' satisfies MotionChoice,
        label: 'a11y.motionSystem',
        description: 'a11y.motionSystemDesc',
      },
      {
        value: 'reduce' satisfies MotionChoice,
        label: 'a11y.motionReduce',
        description: 'a11y.motionReduceDesc',
      },
    ],
  },
  {
    key: 'textSize',
    legend: 'a11y.textSize',
    options: [
      {
        value: 'default' satisfies TextSizeChoice,
        label: 'a11y.textDefault',
        description: 'a11y.textDefaultDesc',
      },
      {
        value: 'large' satisfies TextSizeChoice,
        label: 'a11y.textLarge',
        description: 'a11y.textLargeDesc',
      },
      {
        value: 'larger' satisfies TextSizeChoice,
        label: 'a11y.textLarger',
        description: 'a11y.textLargerDesc',
      },
    ],
  },
  {
    key: 'contrast',
    legend: 'a11y.contrast',
    options: [
      {
        value: 'system' satisfies ContrastChoice,
        label: 'a11y.contrastSystem',
        description: 'a11y.contrastSystemDesc',
      },
      {
        value: 'more' satisfies ContrastChoice,
        label: 'a11y.contrastMore',
        description: 'a11y.contrastMoreDesc',
      },
    ],
  },
];

type Trial = { html: HTMLElement; name: string; before: string | null; applied: string | null };
function restoreTrial(trial: Trial) {
  if (
    document.documentElement !== trial.html ||
    trial.html.getAttribute(trial.name) !== trial.applied
  )
    return;
  if (trial.before === null) trial.html.removeAttribute(trial.name);
  else trial.html.setAttribute(trial.name, trial.before);
}
function trialFor(key: Key, value: string): Trial {
  const { name, none } = ATTRIBUTE[key];
  const html = document.documentElement;
  const trial = {
    html,
    name,
    before: html.getAttribute(name),
    applied: value === none ? null : value,
  };
  if (trial.applied === null) html.removeAttribute(name);
  else html.setAttribute(name, trial.applied);
  return trial;
}

export function AccessibilityForm({ initial }: { initial: AccessibilityPreferences }) {
  const t = useT();
  const [ready, setReady] = useState(false);
  const [prefs, setPrefs] = useState(initial);
  const [saving, setSaving] = useState<Partial<Record<Key, boolean>>>({});
  const [failed, setFailed] = useState<Partial<Record<Key, boolean>>>({});
  const [saved, setSaved] = useState<Partial<Record<Key, boolean>>>({});
  const inFlight = useRef(new Map<Key, Trial>());
  const retired = useRef(new Set<Key>());
  const active = useRef(false);
  useEffect(() => {
    const trials = inFlight.current;
    active.current = true;
    setReady(true);
    return () => {
      active.current = false;
      for (const trial of trials.values()) restoreTrial(trial);
      trials.clear();
    };
  }, []);

  const choose = async (key: Key, value: string) => {
    if (
      !active.current ||
      inFlight.current.has(key) ||
      retired.current.has(key) ||
      prefs[key] === value
    )
      return;
    const previous = prefs[key];
    const trial = trialFor(key, value);
    inFlight.current.set(key, trial);
    setSaving((current) => ({ ...current, [key]: true }));
    setSaved((current) => ({ ...current, [key]: false }));
    setPrefs((current) => ({ ...current, [key]: value }));
    const confirmed = await saveAccessibilityPreference(key, value);
    if (!active.current || inFlight.current.get(key) !== trial) return;
    inFlight.current.delete(key);
    setSaving((current) => ({ ...current, [key]: false }));
    if (!confirmed) {
      retired.current.add(key);
      restoreTrial(trial);
      setPrefs((current) => ({ ...current, [key]: previous }));
      setFailed((current) => ({ ...current, [key]: true }));
      return;
    }
    setSaved((current) => ({ ...current, [key]: true }));
  };

  return (
    <div className="space-y-16">
      {GROUPS.map((group) => (
        <fieldset
          key={group.key}
          className="nx-card p-16"
          disabled={!ready || Boolean(saving[group.key]) || Boolean(failed[group.key])}
        >
          <legend className="float-start mb-8 w-full text-base font-semibold text-text">
            {t(group.legend)}
          </legend>
          <div className="clear-both space-y-8">
            {group.options.map((option) => (
              <label
                key={option.value}
                className="flex cursor-pointer items-start gap-12 rounded-md p-8 hover:bg-surface-hover"
              >
                <input
                  type="radio"
                  name={group.key}
                  value={option.value}
                  checked={prefs[group.key] === option.value}
                  onChange={() => void choose(group.key, option.value)}
                  className="nx-focusable mt-2 h-16 w-16 accent-accent"
                />
                <span>
                  <span className="block text-sm font-medium text-text">{t(option.label)}</span>
                  <span className="block text-xs text-text-muted">{t(option.description)}</span>
                </span>
              </label>
            ))}
          </div>
          <div aria-live="polite">
            {saving[group.key] ? <p>{t('common.saving')}</p> : null}
            {saved[group.key] ? <p>{t('common.saved')}</p> : null}
          </div>
        </fieldset>
      ))}
      {Object.values(failed).some(Boolean) ? (
        <div className="space-y-8">
          <p role="alert" className="text-sm text-danger">
            {t('a11y.saveFailed')}
          </p>
          <button
            className="nx-focusable rounded-sm text-sm underline"
            type="button"
            disabled={Object.values(saving).some(Boolean)}
            onClick={() => window.location.reload()}
          >
            {t('a11y.reloadPreferences')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
