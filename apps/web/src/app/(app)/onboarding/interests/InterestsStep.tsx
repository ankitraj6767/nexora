'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { ConfirmedGuideLink } from '../ConfirmedGuideLink';
import { recordOwnedInterestStep } from '../onboarding-actions';
import type { InterestOwner, InterestData } from '../../interests-actions';
import { useT } from '@/i18n/client';
import { InterestPicker } from '../../InterestPicker';
import { verifyCurrentStepUpScope } from '../../settings/security/step-up-actions';

export function InterestsStep({
  owner,
  data,
}: {
  owner: InterestOwner;
  data: InterestData | null;
}) {
  const t = useT();
  const [acceptedPath, setAcceptedPath] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [retired, setRetired] = useState(false);
  const [pending, startTransition] = useTransition();
  const locked = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding]);
  async function finish(skipped: boolean): Promise<boolean> {
    if (locked.current || retiredRef.current) return false;
    locked.current = true;
    try {
      const result = await recordOwnedInterestStep(owner.userId, owner.binding, skipped);
      if (!mounted.current) return false;
      if (result.ok && (await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
        if (!mounted.current) return false;
        setAcceptedPath(result.next);
        return true;
      }
      retiredRef.current = true;
      setRetired(true);
      setError(result.ok ? t('interests.saveUnconfirmed') : result.error);
      return false;
    } catch {
      retiredRef.current = true;
      if (mounted.current) {
        setRetired(true);
        setError(t('interests.saveUnconfirmed'));
      }
      return false;
    } finally {
      locked.current = false;
    }
  }
  if (acceptedPath)
    return (
      <ConfirmedGuideLink
        destination={acceptedPath}
        label={t('common.continue')}
        className="nx-btn-primary"
      />
    );
  return (
    <>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {data?.topics.length ? (
        <InterestPicker
          owner={owner}
          topics={data.topics}
          chosen={data.view.interests.map((row) => row.key)}
          max={data.view.maxInterests}
          saveLabel={t('interests.saveAndContinue')}
          onFinished={finish}
          reviewHref="/onboarding/interests"
        />
      ) : (
        <div className="nx-card p-24 text-center">
          <p role={data ? 'status' : 'alert'}>
            {t(data ? 'interests.empty' : 'interests.loadError')}
          </p>
          <div className="flex justify-end gap-8 mt-16">
            <a href="/onboarding/interests" className="nx-btn-secondary">
              {t('interests.reviewSelection')}
            </a>
            <button
              type="button"
              disabled={pending || retired}
              className="nx-btn-ghost"
              onClick={() =>
                startTransition(async () => {
                  await finish(true);
                })
              }
            >
              {t('common.skipForNow')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
