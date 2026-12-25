'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import type { InteractionLimitView, InteractionSurface } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { clearInteractionLimits, setInteractionLimits } from '../safety-actions';

/** `InteractionLimitService.MIN_DAYS`..`MAX_DAYS` is 1–28; these are the choices offered inside it. */
const DURATIONS = [1, 3, 7, 14, 21, 28] as const;
const DEFAULT_DAYS = 7;

const SURFACES: { value: InteractionSurface; label: MessageKey; help: MessageKey }[] = [
  {
    value: 'COMMENTS',
    label: 'settings.interactionLimitsPage.surface.COMMENTS',
    help: 'settings.interactionLimitsPage.surfaceHelp.COMMENTS',
  },
  {
    value: 'MESSAGES',
    label: 'settings.interactionLimitsPage.surface.MESSAGES',
    help: 'settings.interactionLimitsPage.surfaceHelp.MESSAGES',
  },
  {
    value: 'MENTIONS',
    label: 'settings.interactionLimitsPage.surface.MENTIONS',
    help: 'settings.interactionLimitsPage.surfaceHelp.MENTIONS',
  },
];

/**
 * The current limits, and the form that turns them on, changes them, or removes them.
 *
 * The response to every write replaces the local copy, so the status card always shows what the server now has
 * in force — including the expiry it computed, which runs from the moment of saving rather than from when
 * limits were first switched on.
 */
export function InteractionLimitsForm({
  initial,
  userId,
  binding,
}: {
  initial: InteractionLimitView;
  userId: string;
  binding: string;
}) {
  const { t, formatLocale } = useLocale();
  const ids = useId();
  const [limits, setLimits] = useState(initial);
  const [days, setDays] = useState<number>(DEFAULT_DAYS);
  const [surfaces, setSurfaces] = useState<InteractionSurface[]>(
    initial.active && initial.surfaces.length > 0
      ? initial.surfaces
      : SURFACES.map((surface) => surface.value),
  );
  const [nonFollowers, setNonFollowers] = useState(initial.active ? initial.nonFollowers : true);
  const [recentFollowers, setRecentFollowers] = useState(
    initial.active ? initial.recentFollowers : true,
  );
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const sending = useRef(false);
  const retiredRef = useRef(false);
  const [retired, setRetired] = useState(false);
  const retire = () => {
    retiredRef.current = true;
    setRetired(true);
    setError(t('settings.interactionLimitsPage.errors.unconfirmed'));
  };

  function describe(code: string | undefined, fallback: string | undefined): string {
    switch (code) {
      case 'NO_SURFACE':
        return t('settings.interactionLimitsPage.errors.NO_SURFACE');
      case 'REQUIRED':
        return t('settings.interactionLimitsPage.errors.NO_AUDIENCE');
      case 'OUT_OF_RANGE':
        return t('settings.interactionLimitsPage.errors.OUT_OF_RANGE');
      default:
        return fallback ?? t('settings.interactionLimitsPage.errors.generic');
    }
  }

  function toggleSurface(value: InteractionSurface, on: boolean) {
    setSurfaces((current) =>
      on
        ? SURFACES.map((surface) => surface.value).filter(
            (candidate) => candidate === value || current.includes(candidate),
          )
        : current.filter((candidate) => candidate !== value),
    );
  }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || retiredRef.current) return;
    sending.current = true;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await setInteractionLimits(userId, binding, limits, {
          durationDays: days,
          surfaces,
          nonFollowers,
          recentFollowers,
        });
        if (!result.ok || !result.limits) {
          if (result.code === 'LIMITS_REVIEW' || result.ok) retire();
          else setError(describe(result.code, result.error));
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        setLimits(result.limits);
        setNotice(t('settings.interactionLimitsPage.saved'));
      } catch {
        retire();
      } finally {
        sending.current = false;
      }
    });
  }

  function remove() {
    if (sending.current || retiredRef.current) return;
    sending.current = true;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await clearInteractionLimits(userId, binding, limits);
        setConfirmingRemove(false);
        if (!result.ok || !result.limits) {
          if (result.code === 'LIMITS_REVIEW' || result.ok) retire();
          else setError(describe(result.code, result.error));
          return;
        }
        if (!(await verifyCurrentStepUpScope(userId, binding)).ok) {
          retire();
          return;
        }
        setLimits(result.limits);
        setNotice(t('settings.interactionLimitsPage.removed'));
      } catch {
        retire();
      } finally {
        sending.current = false;
      }
    });
  }

  const surfaceLabel = (value: InteractionSurface): string => {
    const match = SURFACES.find((surface) => surface.value === value);
    return match ? t(match.label) : value;
  };

  const audience = [
    limits.nonFollowers ? t('settings.interactionLimitsPage.nonFollowers') : null,
    limits.recentFollowers ? t('settings.interactionLimitsPage.recentFollowers') : null,
  ].filter((entry): entry is string => entry !== null);

  return (
    <div className="space-y-16">
      <section aria-labelledby={`${ids}-status`} className="nx-card space-y-8 p-16">
        <h2 id={`${ids}-status`} className="text-sm font-semibold text-text">
          {retired
            ? t('settings.interactionLimitsPage.statusLastKnown')
            : t('settings.interactionLimitsPage.statusTitle')}
        </h2>
        {limits.active ? (
          <>
            <p className="text-sm text-text">
              {limits.expiresAt
                ? t('settings.interactionLimitsPage.statusOn', {
                    time: absoluteTime(limits.expiresAt, formatLocale),
                  })
                : t('settings.interactionLimitsPage.statusOnOpen')}
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-12 gap-y-4 text-xs">
              <dt className="text-text-muted">
                {t('settings.interactionLimitsPage.surfacesLabel')}
              </dt>
              <dd className="text-text">{limits.surfaces.map(surfaceLabel).join(', ')}</dd>
              <dt className="text-text-muted">
                {t('settings.interactionLimitsPage.audienceLabel')}
              </dt>
              <dd className="text-text">{audience.join(', ')}</dd>
              {limits.enabledAt ? (
                <>
                  <dt className="text-text-muted">
                    {t('settings.interactionLimitsPage.sinceLabel')}
                  </dt>
                  <dd className="text-text">{absoluteTime(limits.enabledAt, formatLocale)}</dd>
                </>
              ) : null}
            </dl>

            {confirmingRemove ? (
              <div className="flex flex-wrap items-center justify-end gap-8">
                <p aria-live="polite" className="me-auto text-xs text-text">
                  {t('settings.interactionLimitsPage.removeConfirm')}
                </p>
                <button
                  type="button"
                  onClick={() => setConfirmingRemove(false)}
                  disabled={isPending || retired}
                  className="nx-btn-ghost px-12 text-xs"
                >
                  {t('settings.interactionLimitsPage.keepOn')}
                </button>
                <button
                  type="button"
                  onClick={remove}
                  disabled={isPending || retired}
                  className="nx-btn-secondary px-12 text-xs"
                >
                  <span aria-live="polite">
                    {isPending
                      ? t('settings.interactionLimitsPage.removing')
                      : t('settings.interactionLimitsPage.remove')}
                  </span>
                </button>
              </div>
            ) : (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setConfirmingRemove(true)}
                  disabled={isPending || retired}
                  className="nx-btn-secondary px-12 text-xs"
                >
                  {t('settings.interactionLimitsPage.remove')}
                </button>
              </div>
            )}
          </>
        ) : (
          <p className="text-sm text-text-muted">{t('settings.interactionLimitsPage.statusOff')}</p>
        )}
      </section>

      {retired ? (
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {t('common.retry')}
        </button>
      ) : null}
      <form onSubmit={save} className="nx-card space-y-16 p-16" noValidate>
        <div>
          <label htmlFor={`${ids}-duration`} className="block text-sm font-semibold text-text">
            {t('settings.interactionLimitsPage.durationLabel')}
          </label>
          <p id={`${ids}-duration-hint`} className="mt-2 text-xs text-text-muted">
            {t('settings.interactionLimitsPage.durationHint')}
          </p>
          <select
            id={`${ids}-duration`}
            disabled={isPending || retired}
            value={days}
            onChange={(event) => setDays(Number(event.target.value))}
            aria-describedby={`${ids}-duration-hint`}
            className="nx-input mt-8"
          >
            {DURATIONS.map((value) => (
              <option key={value} value={value}>
                {t('settings.interactionLimitsPage.days', { count: value })}
              </option>
            ))}
          </select>
        </div>

        <fieldset disabled={isPending || retired}>
          <legend className="text-sm font-semibold text-text">
            {t('settings.interactionLimitsPage.surfacesLabel')}
          </legend>
          <ul className="mt-8 space-y-8">
            {SURFACES.map((surface) => (
              <li key={surface.value} className="flex items-start gap-8">
                <input
                  id={`${ids}-${surface.value}`}
                  type="checkbox"
                  checked={surfaces.includes(surface.value)}
                  onChange={(event) => toggleSurface(surface.value, event.target.checked)}
                  aria-describedby={`${ids}-${surface.value}-help`}
                  className="mt-2"
                />
                <span>
                  <label htmlFor={`${ids}-${surface.value}`} className="text-sm text-text">
                    {t(surface.label)}
                  </label>
                  <span
                    id={`${ids}-${surface.value}-help`}
                    className="block text-xs text-text-muted"
                  >
                    {t(surface.help)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset disabled={isPending || retired}>
          <legend className="text-sm font-semibold text-text">
            {t('settings.interactionLimitsPage.audienceLabel')}
          </legend>
          <ul className="mt-8 space-y-8">
            <li className="flex items-start gap-8">
              <input
                id={`${ids}-non-followers`}
                type="checkbox"
                checked={nonFollowers}
                onChange={(event) => setNonFollowers(event.target.checked)}
                aria-describedby={`${ids}-non-followers-help`}
                className="mt-2"
              />
              <span>
                <label htmlFor={`${ids}-non-followers`} className="text-sm text-text">
                  {t('settings.interactionLimitsPage.nonFollowers')}
                </label>
                <span id={`${ids}-non-followers-help`} className="block text-xs text-text-muted">
                  {t('settings.interactionLimitsPage.nonFollowersHelp')}
                </span>
              </span>
            </li>
            <li className="flex items-start gap-8">
              <input
                id={`${ids}-recent-followers`}
                type="checkbox"
                checked={recentFollowers}
                onChange={(event) => setRecentFollowers(event.target.checked)}
                aria-describedby={`${ids}-recent-followers-help`}
                className="mt-2"
              />
              <span>
                <label htmlFor={`${ids}-recent-followers`} className="text-sm text-text">
                  {t('settings.interactionLimitsPage.recentFollowers')}
                </label>
                <span id={`${ids}-recent-followers-help`} className="block text-xs text-text-muted">
                  {t('settings.interactionLimitsPage.recentFollowersHelp')}
                </span>
              </span>
            </li>
          </ul>
        </fieldset>

        <p className="text-xs text-text-muted">{t('settings.interactionLimitsPage.silentNote')}</p>

        {surfaces.length === 0 ? (
          <p className="text-xs text-warning">
            {t('settings.interactionLimitsPage.errors.NO_SURFACE')}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isPending || retired || surfaces.length === 0}
            className="nx-btn-primary px-20"
          >
            <span aria-live="polite">
              {isPending && !confirmingRemove
                ? t('settings.interactionLimitsPage.saving')
                : limits.active
                  ? t('settings.interactionLimitsPage.update')
                  : t('settings.interactionLimitsPage.turnOn')}
            </span>
          </button>
        </div>
      </form>

      {notice ? (
        <p aria-live="polite" className="text-sm text-text-muted">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
