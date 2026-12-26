import { api } from './api';

/** A ceremony is offered only when the API explicitly publishes the configured capability. */
export async function creatorPasskeysAvailable(): Promise<boolean> {
  try {
    const value = await api<{ capabilities?: { webauthn?: boolean } }>('/api/v1/meta/config', {
      anonymous: true,
      expectedStatus: 200,
    });
    return value?.capabilities?.webauthn === true;
  } catch {
    return false;
  }
}
