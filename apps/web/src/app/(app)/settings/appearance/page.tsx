import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { THEME_COOKIE, isTheme } from '@/lib/theme';
import { ThemePicker } from './ThemePicker';

export const metadata: Metadata = { title: 'Appearance' };

export default async function AppearanceSettingsPage() {
  const stored = (await cookies()).get(THEME_COOKIE)?.value;
  const initial = isTheme(stored) ? stored : 'system';

  return (
    <div className="space-y-24">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>Settings
        </Link>
        <h1 className="mt-4 text-xl">Appearance</h1>
        <p className="mt-4 text-sm text-text-muted">
          Saved on this device only. Reduced motion follows your system setting automatically.
        </p>
      </div>
      <ThemePicker initial={initial} />
    </div>
  );
}
