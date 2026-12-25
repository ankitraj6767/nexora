'use client';

import { createContext, useContext } from 'react';
import type { MessageKey, Translator } from '@/i18n/translate';

/**
 * The reaction vocabulary.
 *
 * <h2>Configured on the server, not hard-coded here</h2>
 * `GET /meta/reaction-types` is the list (key, icon key, order). The shell fetches it once and provides it
 * here, so adding a type on the server adds it to every picker without a client release. The default below is
 * only what renders if that fetch failed — it matches today's configuration so a failure degrades to the
 * current set rather than to "Like" alone.
 *
 * The glyph for a key is presentational and lives here; an unknown key (a type added after this client
 * shipped) renders as its label's first letter rather than being dropped, because a reaction somebody can
 * make but not see is a worse bug than an unfamiliar icon.
 */
export const DEFAULT_REACTION_TYPES = ['LIKE', 'LOVE', 'LAUGH', 'WOW', 'SAD', 'SUPPORT'];

const GLYPHS: Record<string, string> = {
  LIKE: '👍',
  LOVE: '❤️',
  LAUGH: '😂',
  WOW: '😮',
  SAD: '😢',
  SUPPORT: '🤗',
};

const ReactionTypesContext = createContext<string[]>(DEFAULT_REACTION_TYPES);
const ReactionViewerContext = createContext<string | undefined>(undefined);

export function ReactionTypesProvider({
  types,
  viewerId,
  children,
}: {
  types: string[];
  viewerId?: string;
  children: React.ReactNode;
}) {
  return (
    <ReactionTypesContext.Provider value={types.length > 0 ? types : DEFAULT_REACTION_TYPES}>
      <ReactionViewerContext.Provider value={viewerId}>{children}</ReactionViewerContext.Provider>
    </ReactionTypesContext.Provider>
  );
}

export function useReactionViewer(): string | undefined {
  return useContext(ReactionViewerContext);
}

export function useReactionTypes(): string[] {
  return useContext(ReactionTypesContext);
}

export function reactionLabel(t: Translator, key: string): string {
  const label = t(`post.reactions.${key}` as MessageKey);
  // The translator returns the key itself for a missing message; turn an unknown type into a readable word.
  return label === `post.reactions.${key}`
    ? key.charAt(0) + key.slice(1).toLowerCase().replace(/_/g, ' ')
    : label;
}

export function reactionGlyph(t: Translator, key: string): string {
  return GLYPHS[key] ?? reactionLabel(t, key).charAt(0);
}
