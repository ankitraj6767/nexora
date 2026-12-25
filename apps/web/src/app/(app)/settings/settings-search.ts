export interface SettingsLink {
  href: string;
  label: string;
  description: string;
}

/** Localized, case-insensitive word matching over the actual displayed titles and descriptions. */
export function filterSettings(sections: readonly SettingsLink[], query: string): SettingsLink[] {
  const words = query.trim().normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  return sections.filter((section) => {
    const text = `${section.label} ${section.description}`.normalize('NFKC').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
