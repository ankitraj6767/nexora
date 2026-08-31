import 'package:flutter/material.dart';

import '../../models/post.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';

/// One post in a feed.
///
/// The like control is optimistic: [onToggleLike] flips the local state immediately and the parent
/// reconciles against the API, rolling back on failure. That is the pattern brief §81 asks for on safe
/// operations, and a reaction is the canonical safe one.
class PostCard extends StatelessWidget {
  const PostCard({
    super.key,
    required this.post,
    required this.onToggleLike,
    this.onComment,
  });

  final Post post;
  final VoidCallback onToggleLike;
  final VoidCallback? onComment;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final liked = post.viewerReaction != null;

    return Container(
      decoration: BoxDecoration(
        color: colors.surface,
        border: Border(bottom: BorderSide(color: colors.border)),
      ),
      padding: const EdgeInsets.fromLTRB(Space.x16, Space.x16, Space.x16, Space.x8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Avatar(label: post.authorDisplayName.isNotEmpty ? post.authorDisplayName : post.authorHandle, seed: post.authorId),
              const SizedBox(width: Space.x12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            post.authorDisplayName.isNotEmpty
                                ? post.authorDisplayName
                                : '@${post.authorHandle}',
                            style: const TextStyle(fontWeight: FontWeight.w600),
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        const SizedBox(width: Space.x6),
                        Text(
                          relativeTime(post.createdAt),
                          style: TextStyle(color: colors.textSubtle, fontSize: 12),
                        ),
                      ],
                    ),
                    Text(
                      '@${post.authorHandle} · ${audienceLabel(post.audience)}',
                      style: TextStyle(color: colors.textMuted, fontSize: 12),
                      overflow: TextOverflow.ellipsis,
                    ),
                  ],
                ),
              ),
              if (post.pendingApproval)
                _Pill(label: 'Under review', color: colors.warning, subtle: colors.warningSubtle),
            ],
          ),
          if (post.body.isNotEmpty) ...[
            const SizedBox(height: Space.x12),
            Text(post.body, style: const TextStyle(fontSize: 15, height: 1.4)),
          ],
          const SizedBox(height: Space.x8),
          Row(
            children: [
              _ActionButton(
                icon: liked ? Icons.favorite : Icons.favorite_border,
                label: compactCount(post.reactionCount),
                active: liked,
                onTap: onToggleLike,
                activeColor: colors.danger,
              ),
              const SizedBox(width: Space.x8),
              _ActionButton(
                icon: Icons.mode_comment_outlined,
                label: compactCount(post.commentCount),
                onTap: onComment,
              ),
              const SizedBox(width: Space.x8),
              _ActionButton(
                icon: Icons.repeat,
                label: compactCount(post.shareCount),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  const _ActionButton({
    required this.icon,
    required this.label,
    this.onTap,
    this.active = false,
    this.activeColor,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final bool active;
  final Color? activeColor;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final color = active ? (activeColor ?? colors.accent) : colors.textMuted;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(Radii.full),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 18, color: color),
            const SizedBox(width: Space.x6),
            Text(label, style: TextStyle(color: color, fontSize: 13)),
          ],
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({required this.label, required this.color, required this.subtle});
  final String label;
  final Color color;
  final Color subtle;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x2),
      decoration: BoxDecoration(color: subtle, borderRadius: BorderRadius.circular(Radii.sm)),
      child: Text(label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w500)),
    );
  }
}
