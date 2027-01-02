import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import 'features/auth/forgot_password_screen.dart';
import 'features/auth/join_screen.dart';
import 'features/auth/login_screen.dart';
import 'features/auth/oauth_signup_screen.dart';
import 'features/auth/phone_sign_in_screen.dart';
import 'features/auth/recover_screen.dart';
import 'features/auth/register_screen.dart';
import 'features/auth/reset_password_screen.dart';
import 'features/auth/verify_screen.dart';
import 'features/auth/welcome_screen.dart';
import 'features/communities/community_create_screen.dart';
import 'features/communities/community_detail_screen.dart';
import 'features/communities/community_invites_screen.dart';
import 'features/communities/community_members_screen.dart';
import 'features/communities/community_moderation_screen.dart';
import 'features/communities/community_settings_screen.dart';
import 'features/communities/pending_community_posts_screen.dart';
import 'features/communities/communities_screen.dart';
import 'features/discover/discover_screen.dart';
import 'features/events/event_attendees_screen.dart';
import 'features/events/event_create_screen.dart';
import 'features/events/event_detail_screen.dart';
import 'features/events/events_screen.dart';
import 'features/home/composer_screen.dart';
import 'features/home/feed_screen.dart';
import 'features/home/home_shell.dart';
import 'features/home/post_detail_screen.dart';
import 'features/media/media_viewer_screen.dart';
import 'features/home/saved_screen.dart';
import 'features/home/scheduled_posts_screen.dart';
import 'features/home/archived_posts_screen.dart';
import 'features/messages/conversation_screen.dart';
import 'features/messages/group_details_screen.dart';
import 'features/messages/group_media_screen.dart';
import 'features/messages/message_requests_screen.dart';
import 'features/messages/message_search_screen.dart';
import 'features/messages/messages_screen.dart';
import 'features/messages/new_conversation_screen.dart';
import 'features/notifications/notifications_screen.dart';
import 'features/onboarding/onboarding_screen.dart';
import 'features/pages/page_create_screen.dart';
import 'features/pages/page_detail_screen.dart';
import 'features/pages/page_insights_screen.dart';
import 'features/pages/page_roles_screen.dart';
import 'features/pages/pages_screen.dart';
import 'features/profile/edit_profile_screen.dart';
import 'features/profile/handle_editor.dart';
import 'features/profile/interests.dart';
import 'features/profile/people_list_screen.dart';
import 'features/profile/profile_screen.dart';
import 'features/profile/creator_insights_screen.dart';
import 'features/profile/requests_screen.dart';
import 'features/reels/reel_create_screen.dart';
import 'features/reels/reels_screen.dart';
import 'features/search/hashtag_screen.dart';
import 'features/search/search_screen.dart';
import 'features/settings/about_screen.dart';
import 'features/settings/account_screen.dart';
import 'features/settings/account_data_screen.dart';
import 'features/settings/accessibility_screen.dart';
import 'features/settings/appearance_screen.dart';
import 'features/settings/blocked_screen.dart';
import 'features/settings/data_saver_screen.dart';
import 'features/settings/delete_account_screen.dart';
import 'features/settings/interaction_limits_screen.dart';
import 'features/settings/language_region_screen.dart';
import 'features/settings/invites_screen.dart';
import 'features/settings/followed_hashtags_screen.dart';
import 'features/settings/muted_words_screen.dart';
import 'features/settings/own_list_screen.dart';
import 'features/settings/notification_settings_screen.dart';
import 'features/settings/privacy_settings_screen.dart';
import 'features/settings/comment_controls_screen.dart';
import 'features/settings/security_screen.dart';
import 'features/settings/sessions_screen.dart';
import 'features/settings/standing_screen.dart';
import 'features/settings/report_history_screen.dart';
import 'features/settings/settings_screen.dart';
import 'features/stories/story_archive_screen.dart';
import 'features/stories/story_create_screen.dart';
import 'features/stories/story_viewer_screen.dart';
import 'features/stories/stories_screen.dart';
import 'models/auth.dart';
import 'models/own_lists.dart';
import 'services/services.dart';
import 'services/session_controller.dart';
import 'widgets/splash.dart';

/// The app's routes.
///
/// `go_router` rather than a `Navigator` stack for two reasons that are not cosmetic:
///
///  - **Deep links.** A notification tap has to land on `/p/{id}` with a working back stack. A push-based
///    router cannot express that without the target screen knowing how it was reached.
///  - **Auth as a redirect.** Sign-in state is checked in one `redirect` rather than by each screen, so
///    there is no sequence of navigations that leaves a signed-out user behind the shell — the class of
///    bug where a stale stack survives a sign-out.
///
/// The shell keeps its four tab branches alive across switches (`StatefulShellRoute`), so returning to the
/// feed does not reload it and lose the scroll position. The bar shows five destinations; Create is the
/// fifth and is intercepted by the shell rather than being a branch (see `kShellDestinationBranches`).
GoRouter buildRouter(Services services) {
  final rootNavigatorKey = GlobalKey<NavigatorState>();

  return GoRouter(
    navigatorKey: rootNavigatorKey,
    initialLocation: '/feed',
    // Rebuilds the redirect whenever the session changes, which is what makes a sign-out actually leave
    // the shell instead of leaving a dead screen on screen.
    refreshListenable: services.session,
    redirect: (context, state) {
      final status = services.session.status;
      final location = state.matchedLocation;
      // `/welcome` counts as an auth route: it is where a signed-out person lands, and it must be left for
      // the feed the moment a session appears.
      final isAuthRoute =
          location == '/welcome' ||
          location.startsWith('/login') ||
          location.startsWith('/register') ||
          location.startsWith('/verify') ||
          location.startsWith('/forgot-password') ||
          location.startsWith('/reset-password') ||
          location.startsWith('/oauth/');
      // An invite link's landing page. Open to both states: signed out it leads to registration, signed in
      // it says the link is for new accounts and offers the inviter's profile.
      final isJoin = location.startsWith('/join/');
      // The contact-change alert's "Secure my account" landing. Open to both states: its reader may be signed
      // out (the account is being taken over) or still signed in on a trusted device.
      final isRecover = location == '/recover';

      switch (status) {
        case AuthStatus.unknown:
          // Still validating a restored session. Hold on the splash rather than flashing sign-in, which
          // is what a user with a valid session would otherwise see on every cold start.
          return location == '/splash' ? null : '/splash';
        case AuthStatus.storageUnavailable:
          return location == '/storage-unavailable'
              ? null
              : '/storage-unavailable';
        case AuthStatus.unreachable:
          return location == '/unreachable' ? null : '/unreachable';
        case AuthStatus.signedOut:
          // The pre-auth welcome screen first, rather than dropping straight onto a sign-in form: a
          // first-time visitor has not decided to sign in yet, and a returning one is a tap away from it.
          // Anyone already inside the auth flow — a reset link, a verify link — stays where they are.
          return isAuthRoute || isJoin || isRecover ? null : '/welcome';
        case AuthStatus.signedIn:
          if (isAuthRoute ||
              location == '/splash' ||
              location == '/unreachable' ||
              location == '/storage-unavailable') {
            return services.session.needsOnboarding ? '/onboarding' : '/feed';
          }
          return null;
      }
    },
    routes: [
      GoRoute(
        path: '/splash',
        builder: (context, state) => const SplashScreen(),
      ),
      GoRoute(
        path: '/storage-unavailable',
        builder: (context, state) => const StorageUnavailableScreen(),
      ),
      GoRoute(
        path: '/unreachable',
        builder: (context, state) => const UnreachableScreen(),
      ),

      // ------------------------------------------------------------------ auth
      GoRoute(
        path: '/welcome',
        builder: (context, state) => const WelcomeScreen(),
      ),
      GoRoute(path: '/login', builder: (context, state) => const LoginScreen()),
      GoRoute(
        path: '/login/phone',
        builder: (context, state) => const PhoneSignInScreen(),
      ),
      GoRoute(
        path: '/oauth/signup',
        builder: (context, state) =>
            OAuthSignupScreen(signup: state.extra as OAuthSignup?),
      ),
      GoRoute(
        path: '/register',
        // `?invite=` from the join screen. In the query rather than `extra` so it survives a process
        // restart mid-form; the token is already in the link that opened the app.
        builder: (context, state) =>
            RegisterScreen(inviteToken: state.uri.queryParameters['invite']),
      ),
      GoRoute(
        path: '/recover',
        builder: (context, state) => const RecoverScreen(),
      ),
      GoRoute(
        path: '/join/:token',
        builder: (context, state) =>
            JoinScreen(token: state.pathParameters['token']!),
      ),
      GoRoute(
        path: '/verify',
        builder: (context, state) =>
            VerifyScreen(email: state.uri.queryParameters['email']),
      ),
      GoRoute(
        path: '/forgot-password',
        builder: (context, state) => const ForgotPasswordScreen(),
      ),
      GoRoute(
        path: '/reset-password',
        // `?token=` from the reset email's deep link; `?phone=` from the forgot-password screen after a
        // reset code was texted, so the number is not typed twice.
        builder: (context, state) => ResetPasswordScreen(
          token: state.uri.queryParameters['token'],
          phone: state.uri.queryParameters['phone'],
        ),
      ),

      // ------------------------------------------------------------ onboarding
      GoRoute(
        path: '/onboarding',
        builder: (context, state) => const OnboardingScreen(),
      ),

      // ----------------------------------------------------------------- shell
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) =>
            HomeShell(navigationShell: navigationShell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/feed',
                builder: (context, state) => const FeedScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/discover',
                builder: (context, state) => const DiscoverScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/messages',
                builder: (context, state) => const MessagesScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/me',
                builder: (context, state) => const ProfileScreen(),
                routes: [
                  GoRoute(
                    path: 'insights',
                    builder: (context, state) => const CreatorInsightsScreen(),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),

      // ---------------------------------------------------------- notifications
      // Out of the shell since notifications moved to Home's bell. Still a real URL, because a tapped push
      // with an unplaceable path opens here (pushTargetRoute), and still pushed with a back button.
      GoRoute(
        path: '/activity',
        builder: (context, state) => const NotificationsScreen(),
      ),
      // ------------------------------------------------------------------ media
      // A dedicated route so the viewer is reachable from any surface — posts, messages, a deep link —
      // on the root navigator, above the tab bar. `extra` carries already-loaded assets (and the hero tags
      // they animate from); `?asset=` is the replayable form and fetches the one asset by id.
      GoRoute(
        path: '/media-viewer',
        parentNavigatorKey: rootNavigatorKey,
        pageBuilder: (context, state) => mediaViewerPage(state),
      ),
      // ------------------------------------------------------------- composing
      GoRoute(
        path: '/compose',
        parentNavigatorKey: rootNavigatorKey,
        builder: (context, state) {
          final extra = state.extra;
          final options = extra is Map<String, dynamic>
              ? extra
              : const <String, dynamic>{};
          return ComposerScreen(
            quotePostId: options['quotePostId'] as String?,
            communityId: options['communityId'] as String?,
            communityName: options['communityName'] as String?,
            communityRules:
                options['communityRules'] is CommunityComposerRulesSnapshot
                ? options['communityRules'] as CommunityComposerRulesSnapshot
                : null,
            // Also read from the query string, not just from `extra`. `extra` does not survive a deep link
            // or a process restart, and "post as this page" is reached by a push from the page screen — so
            // the query form is what makes that push replayable.
            authorPageId:
                options['authorPageId'] as String? ??
                state.uri.queryParameters['pageId'],
            authorPageName: options['authorPageName'] as String?,
          );
        },
      ),

      // ------------------------------------------------------------------ posts
      GoRoute(
        path: '/p/:postId',
        builder: (context, state) =>
            PostDetailScreen(postId: state.pathParameters['postId']!),
      ),
      GoRoute(path: '/saved', builder: (context, state) => const SavedScreen()),
      // The author's own queue of scheduled posts.
      GoRoute(
        path: '/posts/scheduled',
        builder: (context, state) => const ScheduledPostsScreen(),
      ),
      GoRoute(
        path: '/posts/archived',
        builder: (context, state) => const ArchivedPostsScreen(),
      ),

      // --------------------------------------------------------------- profiles
      GoRoute(
        path: '/u/:handle',
        builder: (context, state) =>
            ProfileScreen(handle: state.pathParameters['handle']),
        routes: [
          GoRoute(
            path: 'followers',
            builder: (context, state) => PeopleListScreen(
              handle: state.pathParameters['handle']!,
              kind: PeopleListKind.followers,
            ),
          ),
          GoRoute(
            path: 'following',
            builder: (context, state) => PeopleListScreen(
              handle: state.pathParameters['handle']!,
              kind: PeopleListKind.following,
            ),
          ),
          GoRoute(
            path: 'friends',
            builder: (context, state) => PeopleListScreen(
              handle: state.pathParameters['handle']!,
              kind: PeopleListKind.friends,
            ),
          ),
        ],
      ),
      GoRoute(
        path: '/profile/edit',
        builder: (context, state) => const EditProfileScreen(),
      ),
      GoRoute(
        path: '/requests',
        builder: (context, state) => const RequestsScreen(),
      ),

      // ----------------------------------------------------------------- search
      GoRoute(
        path: '/search',
        builder: (context, state) =>
            SearchScreen(initialQuery: state.uri.queryParameters['q']),
      ),
      GoRoute(
        path: '/tags/:tag',
        builder: (context, state) =>
            HashtagScreen(tag: state.pathParameters['tag']!),
      ),

      // --------------------------------------------------------------- messaging
      GoRoute(
        path: '/messages/new',
        builder: (context, state) => const NewConversationScreen(),
      ),
      GoRoute(
        path: '/messages/search',
        builder: (context, state) =>
            MessageSearchScreen(initialQuery: state.uri.queryParameters['q']),
      ),
      GoRoute(
        path: '/messages/requests',
        builder: (context, state) => const MessageRequestsScreen(),
      ),
      GoRoute(
        path: '/messages/:conversationId',
        builder: (context, state) => ConversationScreen(
          conversationId: state.pathParameters['conversationId']!,
        ),
        routes: [
          GoRoute(
            path: 'details',
            builder: (context, state) => GroupDetailsScreen(
              conversationId: state.pathParameters['conversationId']!,
            ),
            routes: [
              GoRoute(
                path: 'media',
                builder: (context, state) => GroupMediaScreen(
                  conversationId: state.pathParameters['conversationId']!,
                ),
              ),
              GoRoute(
                path: 'add',
                builder: (context, state) => NewConversationScreen(
                  addToConversationId: state.pathParameters['conversationId']!,
                ),
              ),
            ],
          ),
        ],
      ),

      // ---------------------------------------------------------------- stories
      GoRoute(
        path: '/stories',
        builder: (context, state) => const StoriesScreen(),
      ),
      GoRoute(
        path: '/stories/new',
        builder: (context, state) => const StoryCreateScreen(),
      ),
      // Literal paths before `/stories/:userId`, which would otherwise swallow them.
      GoRoute(
        path: '/stories/archive',
        builder: (context, state) => const StoryArchiveScreen(),
      ),
      GoRoute(
        path: '/stories/highlights/:highlightId',
        builder: (context, state) => StoryViewerScreen.highlight(
          highlightId: state.pathParameters['highlightId']!,
        ),
      ),
      GoRoute(
        path: '/stories/view/:storyId',
        builder: (context, state) =>
            StoryViewerScreen.single(storyId: state.pathParameters['storyId']!),
      ),
      GoRoute(
        path: '/stories/:userId',
        builder: (context, state) =>
            StoryViewerScreen(userId: state.pathParameters['userId']!),
      ),

      // ------------------------------------------------------------------ reels
      GoRoute(path: '/reels', builder: (context, state) => const ReelsScreen()),
      GoRoute(
        path: '/reels/new',
        builder: (context, state) => const ReelCreateScreen(),
      ),

      // ------------------------------------------------------------ communities
      GoRoute(
        path: '/communities',
        builder: (context, state) => const CommunitiesScreen(),
      ),
      GoRoute(
        path: '/communities/new',
        builder: (context, state) => const CommunityCreateScreen(),
      ),
      GoRoute(
        path: '/communities/pending',
        builder: (context, state) => const PendingCommunityPostsScreen(),
      ),
      GoRoute(
        path: '/communities/invites',
        builder: (context, state) => const CommunityInvitesScreen(),
      ),
      GoRoute(
        path: '/c/:communityId',
        builder: (context, state) => CommunityDetailScreen(
          communityId: state.pathParameters['communityId']!,
        ),
        routes: [
          GoRoute(
            path: 'members',
            builder: (context, state) => CommunityMembersScreen(
              communityId: state.pathParameters['communityId']!,
            ),
          ),
          GoRoute(
            path: 'moderation',
            builder: (context, state) => CommunityModerationScreen(
              communityId: state.pathParameters['communityId']!,
            ),
          ),
          GoRoute(
            path: 'settings',
            builder: (context, state) => CommunitySettingsScreen(
              communityId: state.pathParameters['communityId']!,
            ),
          ),
        ],
      ),

      // ----------------------------------------------------------------- events
      GoRoute(
        path: '/events',
        builder: (context, state) => EventsScreen(
          initialTab: state.uri.queryParameters['tab'] == 'mine' ? 1 : 0,
        ),
      ),
      // The current community identity and membership are fetched from the selected path/query, not route extras.
      GoRoute(
        path: '/events/new',
        builder: (context, state) {
          final community = state.uri.queryParameters['community'];
          return EventCreateScreen(
            key: ValueKey(community),
            communityId: community == null || community.isEmpty
                ? null
                : community,
          );
        },
      ),
      GoRoute(
        path: '/e/:eventId',
        builder: (context, state) => EventDetailScreen(
          eventId: state.pathParameters['eventId']!,
          focusDiscussion: state.uri.queryParameters['focus'] == 'discussion',
        ),
        routes: [
          // Host and co-hosts only; the API answers 404 to anybody else, which the screen renders as an error.
          GoRoute(
            path: 'attendees',
            builder: (context, state) =>
                EventAttendeesScreen(eventId: state.pathParameters['eventId']!),
          ),
          // Exact selected path ID is authoritative; the editor revalidates current manager standing.
          GoRoute(
            path: 'edit',
            builder: (context, state) => EventEditLoader(
              key: ValueKey(state.pathParameters['eventId']),
              eventId: state.pathParameters['eventId']!,
            ),
          ),
        ],
      ),

      // ------------------------------------------------------------------ pages
      GoRoute(path: '/pages', builder: (context, state) => const PagesScreen()),
      GoRoute(
        path: '/pages/new',
        builder: (context, state) => const PageCreateScreen(),
      ),
      GoRoute(
        path: '/pages/:pageId',
        builder: (context, state) =>
            PageDetailScreen(pageId: state.pathParameters['pageId']!),
        routes: [
          GoRoute(
            path: 'insights',
            builder: (context, state) =>
                PageInsightsScreen(pageId: state.pathParameters['pageId']!),
          ),
          GoRoute(
            path: 'roles',
            builder: (context, state) =>
                PageRolesScreen(pageId: state.pathParameters['pageId']!),
          ),
        ],
      ),

      // --------------------------------------------------------------- settings
      GoRoute(
        path: '/settings',
        builder: (context, state) => const SettingsScreen(),
        routes: [
          GoRoute(
            path: 'privacy',
            builder: (context, state) => const PrivacySettingsScreen(),
          ),
          GoRoute(
            path: 'comment-controls',
            builder: (context, state) => const CommentControlsScreen(),
          ),
          GoRoute(
            path: 'security',
            builder: (context, state) => const SecurityScreen(),
          ),
          GoRoute(
            path: 'sessions',
            builder: (context, state) => const SessionsScreen(),
          ),
          GoRoute(
            path: 'standing',
            builder: (context, state) => const StandingScreen(),
          ),
          GoRoute(
            path: 'reports',
            builder: (context, state) => const ReportHistoryScreen(),
          ),
          GoRoute(
            path: 'notifications',
            builder: (context, state) => const NotificationSettingsScreen(),
          ),
          GoRoute(
            path: 'appearance',
            builder: (context, state) => const AppearanceScreen(),
          ),
          GoRoute(
            path: 'accessibility',
            builder: (context, state) => const AccessibilityScreen(),
          ),
          GoRoute(
            path: 'data-saver',
            builder: (context, state) => const DataSaverScreen(),
          ),
          GoRoute(
            path: 'blocked',
            builder: (context, state) => const BlockedScreen(),
          ),
          GoRoute(
            path: 'muted',
            builder: (context, state) =>
                const OwnListScreen(kind: OwnListKind.muted),
          ),
          GoRoute(
            path: 'restricted',
            builder: (context, state) =>
                const OwnListScreen(kind: OwnListKind.restricted),
          ),
          GoRoute(
            path: 'close-friends',
            builder: (context, state) =>
                const OwnListScreen(kind: OwnListKind.closeFriends),
          ),
          GoRoute(
            path: 'muted-words',
            builder: (context, state) => const MutedWordsScreen(),
          ),
          GoRoute(
            path: 'interaction-limits',
            builder: (context, state) => const InteractionLimitsScreen(),
          ),
          GoRoute(
            path: 'invites',
            builder: (context, state) => const InvitesScreen(),
          ),
          GoRoute(
            path: 'data',
            builder: (context, state) => const AccountDataScreen(),
          ),
          GoRoute(
            path: 'delete',
            builder: (context, state) => const DeleteAccountScreen(),
          ),
          GoRoute(
            path: 'about',
            builder: (context, state) => const AboutScreen(),
          ),
          GoRoute(
            path: 'interests',
            builder: (context, state) => const InterestsScreen(),
          ),
          GoRoute(
            path: 'followed-hashtags',
            builder: (context, state) => const FollowedHashtagsScreen(),
          ),
          GoRoute(
            path: 'username',
            builder: (context, state) => const HandleScreen(),
          ),
          GoRoute(
            path: 'language',
            builder: (context, state) => const LanguageRegionScreen(),
          ),
          GoRoute(
            path: 'account',
            builder: (context, state) => const AccountScreen(),
          ),
        ],
      ),
    ],
    errorBuilder: (context, state) =>
        RouteNotFoundScreen(location: state.uri.toString()),
  );
}
