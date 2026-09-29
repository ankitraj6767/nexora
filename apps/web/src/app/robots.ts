import type { MetadataRoute } from 'next';
import { absoluteUrl } from '@/lib/seo';

/**
 * `robots.txt`.
 *
 * <h2>What is disallowed, and why that is not the privacy control</h2>
 * Every signed-in-only surface is listed so a crawler does not spend its budget on redirects to `/login`, and
 * the server routes (`/api/`, the OAuth and session handlers) because they are not pages at all. Settings,
 * messages and the search results page are named explicitly: a crawled search URL publishes whatever somebody
 * typed into it.
 *
 * This file is a courtesy to well-behaved crawlers, never the thing keeping private content private. That is
 * the API's gate (a stranger's read of a non-public post is a 404) plus a `noindex` on every page that is not
 * public — `robots.txt` is advisory, and a disallowed URL can still be indexed from links if it is not also
 * `noindex`.
 *
 * The public routes — `/u/`, `/p/`, `/pages/`, `/c/`, `/e/` — are allowed, apart from their signed-in
 * sub-pages (management, member lists, follower lists).
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/u/', '/p/', '/pages/', '/c/', '/e/', '/transparency'],
        disallow: [
          '/api/',
          '/oauth/',
          '/session/',
          '/feed',
          '/search',
          '/tags/',
          '/discover',
          '/messages',
          '/notifications',
          '/settings',
          '/saved',
          '/archive',
          '/requests',
          '/stories',
          '/reels',
          '/onboarding',
          '/communities',
          '/events',
          '/pages/new',
          '/c/*/manage',
          '/c/*/members',
          '/c/*/moderation',
          '/e/*/edit',
          '/e/*/attendees',
          '/u/*/followers',
          '/u/*/following',
          '/u/*/friends',
          '/login',
          '/register',
          '/forgot-password',
          '/reset-password',
          '/verify',
          '/recover',
          // Invite links carry a bearer token in the path; the page is also `noindex`.
          '/join/',
        ],
      },
    ],
    sitemap: absoluteUrl('/sitemap.xml'),
  };
}
