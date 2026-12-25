package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;

import java.util.Locale;
import java.util.UUID;

/**
 * The words a push or an email uses for a notification.
 *
 * <h2>Never content</h2>
 * A notification row holds ids, not text, and this keeps it that way outward: a push says "Ankit commented on your
 * post", never what the comment said. The comment may be deleted, held for review or hidden by the time the phone
 * lights up, and a lock screen is visible to whoever holds the phone. {@code previewMode} then decides whether even
 * the name may show.
 */
final class NotificationCopy {

    /** Appended to an event path to open its discussion: the mobile focus parameter and the web anchor. */
    static final String EVENT_DISCUSSION_FOCUS = "?focus=discussion#discussion-heading";

    private NotificationCopy() {
    }

    record Copy(String title, String body, String path) {
    }

    static Copy of(NotificationCategory category, String actorName, String previewMode, String locale,
                   String productName, String targetType, UUID targetId) {
        boolean hindi = locale != null && Locale.forLanguageTag(locale).getLanguage().equals("hi");
        String path = path(category, targetType, targetId);
        if ("GENERIC".equals(previewMode) && !category.isCritical()) {
            return new Copy(productName, hindi ? "आपके लिए एक नई सूचना है" : "You have a new notification", path);
        }
        String who = actorName == null || actorName.isBlank() ? (hindi ? "कोई" : "Someone") : actorName;
        String body = hindi ? hindi(category, who) : english(category, who);
        return new Copy(productName, body, path);
    }

    private static String english(NotificationCategory category, String who) {
        return switch (category) {
            case FOLLOW -> who + " started following you";
            case FOLLOW_REQUEST -> who + " asked to follow you";
            case FRIEND_REQUEST -> who + " sent you a friend request";
            case FRIEND_ACCEPTED -> who + " accepted your friend request";
            case REACTION -> who + " reacted to your post";
            case COMMENT -> who + " commented on your post";
            case REPLY -> who + " replied to your comment";
            case MENTION -> who + " mentioned you";
            case COMMUNITY_INVITE -> who + " invited you to a community";
            case COMMUNITY_JOIN_REQUEST -> who + " asked to join your community";
            // No actor by design (Notify.system): the moderators as a group, never one of them by name.
            case COMMUNITY_POST_REMOVED -> "Community moderators removed one of your posts";
            case MESSAGE -> "New message from " + who;
            case MESSAGE_REQUEST_ACCEPTED -> who + " accepted your message request";
            case EVENT_INVITE -> who + " invited you to an event";
            case EVENT_REMINDER -> "An event you're going to starts soon";
            case EVENT_DISCUSSION -> who + " posted in an event you host";
            case PAGE_ACTIVITY -> "New activity on a page you manage";
            case CREATOR_UPDATE -> who + " posted something new";
            case SECURITY_ALERT -> "Security alert: there was a change to your account";
            case ENFORCEMENT_NOTICE -> "There's an update about your account";
            case DATA_REQUEST_READY -> "Your data export is ready to download";
            case INVITE_ACCEPTED -> who + " joined through your invite";
        };
    }

    private static String hindi(NotificationCategory category, String who) {
        return switch (category) {
            case FOLLOW -> who + " ने आपको फ़ॉलो करना शुरू किया";
            case FOLLOW_REQUEST -> who + " आपको फ़ॉलो करना चाहते हैं";
            case FRIEND_REQUEST -> who + " ने आपको फ़्रेंड रिक्वेस्ट भेजी";
            case FRIEND_ACCEPTED -> who + " ने आपकी फ़्रेंड रिक्वेस्ट स्वीकार की";
            case REACTION -> who + " ने आपकी पोस्ट पर प्रतिक्रिया दी";
            case COMMENT -> who + " ने आपकी पोस्ट पर टिप्पणी की";
            case REPLY -> who + " ने आपकी टिप्पणी का जवाब दिया";
            case MENTION -> who + " ने आपका उल्लेख किया";
            case COMMUNITY_INVITE -> who + " ने आपको एक समुदाय में आमंत्रित किया";
            case COMMUNITY_JOIN_REQUEST -> who + " आपके समुदाय में शामिल होना चाहते हैं";
            case COMMUNITY_POST_REMOVED -> "समुदाय के मॉडरेटरों ने आपकी एक पोस्ट हटा दी";
            case MESSAGE -> who + " का नया संदेश";
            case MESSAGE_REQUEST_ACCEPTED -> who + " ने आपका संदेश अनुरोध स्वीकार किया";
            case EVENT_INVITE -> who + " ने आपको एक इवेंट में आमंत्रित किया";
            case EVENT_REMINDER -> "आप जिस इवेंट में जा रहे हैं वह जल्द शुरू होगा";
            case EVENT_DISCUSSION -> who + " ने आपके होस्ट किए इवेंट में पोस्ट किया";
            case PAGE_ACTIVITY -> "आपके पेज पर नई गतिविधि";
            case CREATOR_UPDATE -> who + " ने कुछ नया पोस्ट किया";
            case SECURITY_ALERT -> "सुरक्षा अलर्ट: आपके खाते में बदलाव हुआ";
            case ENFORCEMENT_NOTICE -> "आपके खाते के बारे में एक अपडेट है";
            case DATA_REQUEST_READY -> "आपका डेटा एक्सपोर्ट डाउनलोड के लिए तैयार है";
            case INVITE_ACCEPTED -> who + " आपके आमंत्रण से जुड़े";
        };
    }

    /** Where the app should open. A path, not a URL, so each client resolves it against its own origin. */
    static String path(NotificationCategory category, String targetType, UUID targetId) {
        return switch (category) {
            case SECURITY_ALERT -> "/settings/security/sessions";
            case ENFORCEMENT_NOTICE -> "/settings/standing";
            // The settings page, never the archive: the download link is minted there after a password check.
            case DATA_REQUEST_READY -> "/settings/account";
            case FRIEND_REQUEST, FOLLOW_REQUEST -> "/requests";
            // An invite is actionable before membership grants access to a private community.
            // Always open the recipient's own invitations inbox rather than a community detail route.
            case COMMUNITY_INVITE -> "/communities/invites";
            case MESSAGE, MESSAGE_REQUEST_ACCEPTED ->
                    targetId != null && "CONVERSATION".equals(targetType) ? "/messages/" + targetId : "/messages";
            case EVENT_INVITE, EVENT_REMINDER -> targetId != null ? "/e/" + targetId : "/events";
            // The event page, focused on its discussion section, because that is where the entry is. Both spellings
            // ride along: `focus=discussion` is what the mobile route reads (EventDetailScreen scrolls to it), and the
            // fragment is the web page's own anchor (EventDiscussion.tsx), which a browser follows with no script. The
            // in-app row already links there (notification-rows.ts); a push or an email must not land lower.
            case EVENT_DISCUSSION -> targetId != null && "EVENT".equals(targetType)
                    ? "/e/" + targetId + EVENT_DISCUSSION_FOCUS
                    : "/events";
            default -> targetId != null && "POST".equals(targetType) ? "/p/" + targetId : "/notifications";
        };
    }
}
