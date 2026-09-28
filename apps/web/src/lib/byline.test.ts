import { describe, expect, it } from 'vitest';
import { bylineInitial, postByline } from './byline';
import type { PostView } from './types';

/** Only the fields `postByline` reads; the rest of `PostView` is irrelevant to attribution. */
function post(fields: Partial<PostView>): PostView {
  return { id: 'p1', ...fields } as PostView;
}

describe('postByline', () => {
  it('attributes an account post by display name, linking the handle', () => {
    expect(postByline(post({ authorDisplayName: 'Nina Rao', authorHandle: 'nina' }))).toEqual({
      name: 'Nina Rao',
      href: '/u/nina',
      secondary: '@nina',
      verified: false,
      isPage: false,
    });
  });

  it('falls back to the handle when the display name is missing or blank', () => {
    expect(postByline(post({ authorHandle: 'nina' })).name).toBe('@nina');
    expect(postByline(post({ authorDisplayName: '   ', authorHandle: 'nina' })).name).toBe('@nina');
    expect(postByline(post({ authorDisplayName: '', authorHandle: 'nina' })).name).toBe('@nina');
  });

  it('trims the values it displays', () => {
    const byline = postByline(post({ authorDisplayName: '  Nina  ', authorHandle: ' nina ' }));
    expect(byline.name).toBe('Nina');
    expect(byline.href).toBe('/u/nina');
  });

  it('uses "Someone" and no link for a deleted account', () => {
    expect(postByline(post({}))).toEqual({
      name: 'Someone',
      href: null,
      secondary: null,
      verified: false,
      isPage: false,
    });
  });

  it('attributes a page post to the page, carrying its verification', () => {
    const byline = postByline(
      post({
        authorPage: { pageId: 'pg1', slug: 'city-library', name: 'City Library', verified: true },
      }),
    );
    expect(byline).toEqual({
      name: 'City Library',
      href: '/pages/city-library',
      secondary: '@city-library',
      verified: true,
      isPage: true,
    });
  });

  it('prefers the page over any account fields', () => {
    const byline = postByline(
      post({
        authorDisplayName: 'Nina',
        authorHandle: 'nina',
        authorPage: { pageId: 'pg1', slug: 'lib', name: 'Library', verified: false },
      }),
    );
    expect(byline.isPage).toBe(true);
    expect(byline.name).toBe('Library');
  });

  it('falls back to "Someone" for an unnamed page, with no secondary line for a blank slug', () => {
    const byline = postByline(
      post({ authorPage: { pageId: 'pg1', slug: ' ', name: '', verified: false } }),
    );
    expect(byline.name).toBe('Someone');
    expect(byline.secondary).toBeNull();
  });
});

describe('bylineInitial', () => {
  const initial = (name: string) =>
    bylineInitial({ name, href: null, secondary: null, verified: false, isPage: false });

  it('upper-cases the first character', () => {
    expect(initial('nina')).toBe('N');
  });

  it('skips a leading @ so a handle-only byline shows a letter', () => {
    expect(initial('@nina')).toBe('N');
  });

  it('keeps an astral-plane character whole instead of splitting a surrogate pair', () => {
    expect(initial('😀 party')).toBe('😀');
    expect(initial('𝒜lpha')).toBe('𝒜');
  });

  it('shows "?" when nothing is left', () => {
    expect(initial('@')).toBe('?');
  });
});
