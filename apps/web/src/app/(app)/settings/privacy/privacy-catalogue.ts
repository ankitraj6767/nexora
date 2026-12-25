export interface PrivacySettingValue {
  key: string;
  kind: 'LEVEL' | 'AUDIENCE' | 'BOOLEAN';
  value: string;
  defaultValue: string;
  explicit: boolean;
}
export interface PrivacyCatalogue {
  settings: PrivacySettingValue[];
  minor: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export const privacyKey = /^privacy\.[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
export const privacyEnum = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Unknown future keys and enum values remain visible; an unsupported kind or malformed receipt does not. */
export function readPrivacyCatalogue(value: unknown): PrivacyCatalogue | null {
  if (
    !record(value) ||
    typeof value.minor !== 'boolean' ||
    !Array.isArray(value.settings) ||
    value.settings.length < 1 ||
    value.settings.length > 500
  )
    return null;
  const rows: unknown[] = value.settings;
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      !record(row) ||
      typeof row.key !== 'string' ||
      row.key.length > 150 ||
      !privacyKey.test(row.key) ||
      seen.has(row.key) ||
      (row.kind !== 'LEVEL' && row.kind !== 'AUDIENCE' && row.kind !== 'BOOLEAN') ||
      typeof row.value !== 'string' ||
      typeof row.defaultValue !== 'string' ||
      typeof row.explicit !== 'boolean'
    )
      return null;
    if (row.kind === 'BOOLEAN') {
      if (!['true', 'false'].includes(row.value) || !['true', 'false'].includes(row.defaultValue))
        return null;
    } else if (!privacyEnum.test(row.value) || !privacyEnum.test(row.defaultValue)) return null;
    seen.add(row.key);
  }
  return { minor: value.minor, settings: rows as PrivacySettingValue[] };
}
