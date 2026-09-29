import { api } from './api';
import type { MetaConfig } from './types';

/**
 * What this deployment can do, read from `GET /api/v1/meta/config`.
 *
 * Fails closed: if the API cannot be reached, a capability is reported absent, so the UI hides a control rather
 * than offering one that cannot work.
 */
export interface SignInCapabilities {
  phone: boolean;
  google: boolean;
  apple: boolean;
  /** Passwordless "Sign in with a passkey" (`capabilities.passkeySignIn`). */
  passkey: boolean;
}

export async function signInCapabilities(): Promise<SignInCapabilities> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });
    return {
      phone: Boolean(config.capabilities?.phoneSignIn),
      google: Boolean(config.capabilities?.googleSignIn),
      apple: Boolean(config.capabilities?.appleSignIn),
      passkey: Boolean(config.capabilities?.passkeySignIn),
    };
  } catch {
    return { phone: false, google: false, apple: false, passkey: false };
  }
}

export async function phoneSignInAvailable(): Promise<boolean> {
  return (await signInCapabilities()).phone;
}

/**
 * Whether passkey ceremonies can run on this deployment (`capabilities.webauthn`). Passkey controls are hidden
 * when it is false — or unreadable, failing closed like the rest of this file.
 */
export async function webauthnAvailable(): Promise<boolean> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });
    return Boolean(config.capabilities?.webauthn);
  } catch {
    return false;
  }
}

/** Whether the API can transcode video, so the composers offer it. */
export async function videoUploadAvailable(): Promise<boolean> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });
    return Boolean(config.capabilities?.videoUpload);
  } catch {
    return false;
  }
}
