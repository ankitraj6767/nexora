import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { readAccessibility } from '@/lib/accessibility';
import { getT } from '@/i18n/server';
import { AccessibilityForm } from './AccessibilityForm';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('a11y.title') };
}

/**
 * Accessibility preferences for this device: motion, text size, contrast.
 *
 * Server-rendered from the same cookies the root layout reads, so the radios show exactly what the page is
 * currently applying. Each choice saves on its own (there is no Save button to forget), and each is applied
 * to `<html>` immediately so the effect is visible while the round trip completes.
 */
export default async function AccessibilitySettingsPage() {
  const jar = await cookies();
  const initial = readAccessibility((name) => jar.get(name)?.value);
  const t = await getT();

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          {/* Mirrored in RTL, where "back" points the other way. */}
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>{' '}
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('a11y.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('a11y.lead')}</p>
      </div>
      <AccessibilityForm initial={initial} />
    </div>
  );
}
