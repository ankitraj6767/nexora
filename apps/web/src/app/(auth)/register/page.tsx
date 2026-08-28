import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { hasSession } from '@/lib/session';
import { AuthForm } from '../AuthForm';
import { register } from '../actions';

export const metadata: Metadata = { title: 'Create an account' };

export default async function RegisterPage() {
  if (await hasSession()) {
    redirect('/feed');
  }

  return (
    <>
      <h1 className="mb-4 text-xl">Create your account</h1>
      <p className="mb-24 text-sm text-text-muted">Takes about a minute.</p>

      <AuthForm action={register} submitLabel="Create account" pendingLabel="Creating…">
        <div>
          <label className="nx-label" htmlFor="displayName">
            Name
          </label>
          <input
            id="displayName"
            name="displayName"
            type="text"
            className="nx-input"
            autoComplete="name"
            maxLength={60}
            autoFocus
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="handle">
            Username
          </label>
          <input
            id="handle"
            name="handle"
            type="text"
            className="nx-input"
            autoComplete="username"
            // Mirrors the server's handle rule. Client validation is a courtesy that saves a round
            // trip; the server is the authority and re-checks, including the reserved-handle list
            // this cannot know about.
            pattern="[a-zA-Z0-9_]{3,30}"
            maxLength={30}
            aria-describedby="handle-help"
            required
          />
          <p id="handle-help" className="mt-4 text-xs text-text-muted">
            3–30 characters. Letters, numbers and underscores.
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            name="email"
            type="email"
            className="nx-input"
            autoComplete="email"
            required
          />
        </div>

        <div>
          <label className="nx-label" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            className="nx-input"
            autoComplete="new-password"
            minLength={12}
            aria-describedby="password-help"
            required
          />
          <p id="password-help" className="mt-4 text-xs text-text-muted">
            At least 12 characters. Avoid your name or email.
          </p>
        </div>

        <div>
          <label className="nx-label" htmlFor="birthDate">
            Date of birth
          </label>
          <input
            id="birthDate"
            name="birthDate"
            type="date"
            className="nx-input"
            aria-describedby="birth-help"
            required
          />
          <p id="birth-help" className="mt-4 text-xs text-text-muted">
            You need to be 13 or older. We use this for age-appropriate defaults, and it is not
            shown on your profile.
          </p>
        </div>
      </AuthForm>

      <p className="mt-24 text-center text-sm text-text-muted">
        Already have an account?{' '}
        <Link
          href="/login"
          className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
        >
          Sign in
        </Link>
      </p>
    </>
  );
}
