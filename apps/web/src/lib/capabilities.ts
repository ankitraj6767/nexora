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
}

export async function signInCapabilities(): Promise<SignInCapabilities> {
  try {
    const config = await api<MetaConfig>('/api/v1/meta/config', { anonymous: true });
    return {
      phone: Boolean(config.capabilities?.phoneSignIn),
      google: Boolean(config.capabilities?.googleSignIn),
      apple: Boolean(config.capabilities?.appleSignIn),
    };
  } catch {
    return { phone: false, google: false, apple: false };
  }
}

export async function phoneSignInAvailable(): Promise<boolean> {
  return (await signInCapabilities()).phone;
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
