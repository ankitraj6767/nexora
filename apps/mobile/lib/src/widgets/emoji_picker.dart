import 'package:flutter/material.dart';

import '../core/local_store.dart';
import '../l10n/generated/app_localizations.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// A lightweight in-app emoji grid for the message and comment composers.
///
/// No package: the platform keyboard already has a full emoji picker, so this is the quick-access set
/// people reach for most — a few hundred code points in eight groups, rendered by the system emoji font —
/// plus the ones this person picked recently. A dependency that ships its own emoji catalogue, search index
/// and skin-tone data would be most of an app's worth of assets for a shortcut.
///
/// Recents are kept in [LocalStore] (most recent first, [RecentEmoji.capacity] of them) and, like the
/// keyboard's own, survive sign-out.
Future<String?> showEmojiPicker(BuildContext context) {
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (context) => const FractionallySizedBox(heightFactor: 0.55, child: EmojiPicker()),
  );
}

/// Inserts [text] at [controller]'s cursor (replacing any selection), leaving the cursor after it.
void insertAtCursor(TextEditingController controller, String text) {
  final value = controller.value;
  final selection = value.selection;
  final start = selection.isValid ? selection.start : value.text.length;
  final end = selection.isValid ? selection.end : value.text.length;
  final next = value.text.replaceRange(start, end, text);
  controller.value = value.copyWith(
    text: next,
    selection: TextSelection.collapsed(offset: start + text.length),
    composing: TextRange.empty,
  );
}

/// The recently used list: pure so it can be tested without a store.
class RecentEmoji {
  const RecentEmoji._();

  static const capacity = 24;

  /// [emoji] moved to the front, without duplicates, capped at [capacity].
  static List<String> use(List<String> recent, String emoji) =>
      [emoji, ...recent.where((existing) => existing != emoji)].take(capacity).toList(growable: false);

  static Future<void> record(LocalStore store, String emoji) async {
    final recent = await store.readRecentEmoji();
    await store.writeRecentEmoji(use(recent, emoji));
  }
}

/// The grid itself, with a tab per group. Pops the chosen emoji.
class EmojiPicker extends StatefulWidget {
  const EmojiPicker({super.key});

  @override
  State<EmojiPicker> createState() => _EmojiPickerState();
}

class _EmojiPickerState extends State<EmojiPicker> {
  List<String>? _recent;

  @override
  void initState() {
    super.initState();
    NexoraScope.of(context).store.readRecentEmoji().then((recent) {
      if (mounted) setState(() => _recent = recent);
    });
  }

  Future<void> _pick(String emoji) async {
    final store = NexoraScope.of(context).store;
    Navigator.of(context).pop(emoji);
    await RecentEmoji.record(store, emoji);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final recent = _recent ?? const <String>[];
    final groups = <(String, IconData, List<String>)>[
      (l10n.emojiRecent, Icons.history, recent),
      (l10n.emojiSmileys, Icons.emoji_emotions_outlined, _smileys),
      (l10n.emojiPeople, Icons.waving_hand_outlined, _people),
      (l10n.emojiNature, Icons.eco_outlined, _nature),
      (l10n.emojiFood, Icons.fastfood_outlined, _food),
      (l10n.emojiActivities, Icons.sports_soccer_outlined, _activities),
      (l10n.emojiTravel, Icons.directions_car_outlined, _travel),
      (l10n.emojiObjects, Icons.lightbulb_outline, _objects),
      (l10n.emojiSymbols, Icons.favorite_border, _symbols),
    ];

    return DefaultTabController(
      // Opens on recents when there are any, otherwise on smileys.
      initialIndex: recent.isEmpty ? 1 : 0,
      length: groups.length,
      key: ValueKey(recent.isEmpty),
      child: Column(
        children: [
          Semantics(
            header: true,
            child: Text(l10n.emojiPickerTitle, style: Theme.of(context).textTheme.titleMedium),
          ),
          TabBar(
            isScrollable: true,
            tabAlignment: TabAlignment.start,
            tabs: [
              for (final (label, icon, _) in groups)
                Tab(icon: Icon(icon, semanticLabel: label), height: 44),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                for (final (label, _, emoji) in groups)
                  emoji.isEmpty
                      ? Center(
                          child: Padding(
                            padding: const EdgeInsets.all(Space.x24),
                            child: Text(
                              l10n.emojiRecentEmpty,
                              textAlign: TextAlign.center,
                              style: TextStyle(color: colors.textMuted),
                            ),
                          ),
                        )
                      : GridView.builder(
                          key: PageStorageKey(label),
                          padding: const EdgeInsets.all(Space.x8),
                          gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
                            maxCrossAxisExtent: 48,
                            mainAxisExtent: 48,
                          ),
                          itemCount: emoji.length,
                          itemBuilder: (context, index) {
                            final value = emoji[index];
                            // 48 dp cells: the tap target, not the glyph, is what has to be big enough.
                            return InkWell(
                              key: ValueKey('emoji-$label-$value'),
                              borderRadius: BorderRadius.circular(Radii.md),
                              onTap: () => _pick(value),
                              child: Center(
                                child: Text(value, style: const TextStyle(fontSize: 26)),
                              ),
                            );
                          },
                        ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

List<String> _split(String value) => value.split(' ').where((e) => e.isNotEmpty).toList(growable: false);

final _smileys = _split(
    '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 '
    '🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 '
    '😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 '
    '🤡 👻 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾');

final _people = _split(
    '👋 🤚 🖐 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 '
    '✍️ 💅 🤳 💪 🦾 👀 👁 👅 👄 🧠 🫶 👶 🧒 👦 👧 🧑 👱 👨 👩 🧓 👴 👵 🙍 🙎 🙅 🙆 💁 🙋 🧏 🙇 '
    '🤦 🤷 🧑‍💻 🧑‍🎓 🧑‍🏫 🧑‍🍳 🧑‍🎨 🧑‍🚀 👮 🕵️ 💂 👷 🤴 👸 🦸 🦹 🧙 🧚 🧛 💃 🕺 👯 🧘 👫 👬 👭 💏 💑 👪');

final _nature = _split(
    '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 '
    '🐝 🐛 🦋 🐌 🐞 🐜 🐢 🐍 🦎 🐙 🦑 🦀 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦒 🐪 🐄 🐎 🐖 🐑 '
    '🌵 🎄 🌲 🌳 🌴 🌱 🌿 ☘️ 🍀 🍁 🍂 🍃 🌺 🌻 🌹 🥀 🌷 🌼 🌸 💐 🍄 🌎 🌙 ⭐ 🌟 ✨ ⚡ 🔥 🌈 ☀️ '
    '⛅ ☁️ 🌧 ⛈ ❄️ ☃️ 🌊 💧');

final _food = _split(
    '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶 🌽 🥕 🧄 🧅 🥔 🍠 '
    '🥐 🥯 🍞 🥖 🧀 🥚 🍳 🥞 🧇 🥓 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 '
    '🍘 🍥 🥮 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🥜 🍯 🥛 ☕ 🍵 🧃 🥤 🧋 🍺 🍻 🥂 🍷 🍹');

final _activities = _split(
    '⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🏓 🏸 🏒 🏑 🏏 🥅 ⛳ 🏹 🎣 🥊 🥋 🎽 🛹 ⛸ 🥌 🎿 🏂 🏋️ 🤸 ⛹️ '
    '🤺 🤾 🏌️ 🏇 🧗 🚴 🏊 🏄 🏆 🥇 🥈 🥉 🏅 🎖 🎗 🎫 🎟 🎪 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 '
    '🎲 ♟ 🎯 🎳 🎮 🎰 🧩');

final _travel = _split(
    '🚗 🚕 🚙 🚌 🚎 🏎 🚓 🚑 🚒 🚐 🛻 🚚 🚛 🚜 🛵 🏍 🛺 🚲 🛴 🚨 🚆 🚇 🚊 🚉 ✈️ 🛫 🛬 🚀 🛸 🚁 '
    '⛵ 🚤 🛳 🚢 ⚓ 🗺 🗽 🗼 🏰 🏯 🏟 🎡 🎢 🎠 ⛲ 🏖 🏝 🏜 🌋 ⛰ 🏔 🗻 🏕 🏠 🏡 🏢 🏬 🏥 🏦 🏨 '
    '🏫 🏛 🕌 🛕 ⛪ 🕍 🌅 🌄 🌠 🎆 🎇 🌃 🌉 🌌');

final _objects = _split(
    '⌚ 📱 💻 ⌨️ 🖥 🖨 🖱 💽 💾 💿 📷 📸 📹 🎥 📞 ☎️ 📺 📻 🎙 ⏰ ⏳ 🔋 🔌 💡 🔦 🕯 💸 💵 💰 💳 '
    '💎 ⚖️ 🔧 🔨 🛠 ⚙️ 🧲 🔫 💣 🔪 🛡 🔮 💈 🧪 💊 💉 🩹 🧬 🔭 🔬 🧹 🧺 🧻 🚽 🛁 🔑 🗝 🚪 🛋 🛏 '
    '🧸 🎁 🎈 🎀 🎊 🎉 🪅 ✉️ 📩 📦 📜 📄 📅 📆 📇 📈 📉 📊 📋 📌 📍 📎 🖊 ✏️ 📝 📚 📖 🔖 🔗 🔒');

final _symbols = _split(
    '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ☮️ ✝️ ☪️ 🕉 ☸️ ✡️ 🔯 🕎 ☯️ ☦️ 🛐 '
    '⛎ ♈ ♉ ♊ ♋ ♌ ♍ ♎ ♏ ♐ ♑ ♒ ♓ 🆔 ⚛️ ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ➗ ✖️ ♾ 💯 🔔 🔕 🎵 🎶 '
    '💤 💢 💬 💭 🗯 ♠️ ♣️ ♥️ ♦️ 🃏 🀄 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ 🟤 🔺 🔻 🔸 🔹 ⭕ ❓ ❔ ❗ ❕ ‼️ ⁉️ ⚠️ '
    '🚫 ⛔ 🔞 ♻️ 🏁 🚩 🏳️ 🏴 🏳️‍🌈');
