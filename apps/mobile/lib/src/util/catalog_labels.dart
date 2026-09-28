import '../l10n/generated/app_localizations.dart';

/// Localised names for the server's key-only catalogues: feelings (`GET /meta/feelings`) and interest topics
/// (`GET /interests`). Both carry keys and no display names by design — the client localises.
///
/// An unknown key (the server added one after this build) falls back to a readable form of the key rather
/// than disappearing, because hiding a choice the server offers would be a silent capability gap.

/// The glyph for a feeling, matching `posts.api.Feeling`. Used where the catalogue has not been fetched —
/// a post card renders synchronously — and superseded by the server's own emoji when it has.
const Map<String, String> feelingEmoji = {
  'HAPPY': '😊',
  'LOVED': '🥰',
  'GRATEFUL': '🙏',
  'EXCITED': '🤩',
  'CELEBRATING': '🎉',
  'BLESSED': '😇',
  'PROUD': '😌',
  'MOTIVATED': '💪',
  'RELAXED': '😎',
  'THINKING': '🤔',
  'CURIOUS': '🧐',
  'NOSTALGIC': '🥹',
  'HOPEFUL': '🌱',
  'TIRED': '😴',
  'SAD': '😢',
  'STRESSED': '😣',
  'SICK': '🤒',
  'FRUSTRATED': '😤',
  'MISSING_SOMEONE': '💭',
};

String feelingLabel(L10n l10n, String key) => switch (key) {
      'HAPPY' => l10n.feelingHappy,
      'LOVED' => l10n.feelingLoved,
      'GRATEFUL' => l10n.feelingGrateful,
      'EXCITED' => l10n.feelingExcited,
      'CELEBRATING' => l10n.feelingCelebrating,
      'BLESSED' => l10n.feelingBlessed,
      'PROUD' => l10n.feelingProud,
      'MOTIVATED' => l10n.feelingMotivated,
      'RELAXED' => l10n.feelingRelaxed,
      'THINKING' => l10n.feelingThinking,
      'CURIOUS' => l10n.feelingCurious,
      'NOSTALGIC' => l10n.feelingNostalgic,
      'HOPEFUL' => l10n.feelingHopeful,
      'TIRED' => l10n.feelingTired,
      'SAD' => l10n.feelingSad,
      'STRESSED' => l10n.feelingStressed,
      'SICK' => l10n.feelingSick,
      'FRUSTRATED' => l10n.feelingFrustrated,
      'MISSING_SOMEONE' => l10n.feelingMissingSomeone,
      _ => _readable(key),
    };

String interestLabel(L10n l10n, String key) => switch (key) {
      'music' => l10n.interestMusic,
      'film-tv' => l10n.interestFilmTv,
      'photography' => l10n.interestPhotography,
      'art-design' => l10n.interestArtDesign,
      'writing' => l10n.interestWriting,
      'cricket' => l10n.interestCricket,
      'football' => l10n.interestFootball,
      'fitness' => l10n.interestFitness,
      'esports' => l10n.interestEsports,
      'technology' => l10n.interestTechnology,
      'programming' => l10n.interestProgramming,
      'ai-ml' => l10n.interestAiMl,
      'startups' => l10n.interestStartups,
      'finance' => l10n.interestFinance,
      'careers' => l10n.interestCareers,
      'food-cooking' => l10n.interestFoodCooking,
      'travel' => l10n.interestTravel,
      'fashion' => l10n.interestFashion,
      'home-garden' => l10n.interestHomeGarden,
      'parenting' => l10n.interestParenting,
      'pets' => l10n.interestPets,
      'health-wellbeing' => l10n.interestHealthWellbeing,
      'science' => l10n.interestScience,
      'history' => l10n.interestHistory,
      'books' => l10n.interestBooks,
      'education' => l10n.interestEducation,
      'environment' => l10n.interestEnvironment,
      'gaming' => l10n.interestGaming,
      'diy-crafts' => l10n.interestDiyCrafts,
      'automotive' => l10n.interestAutomotive,
      'comedy' => l10n.interestComedy,
      'news-current' => l10n.interestNewsCurrent,
      'local-community' => l10n.interestLocalCommunity,
      'spirituality' => l10n.interestSpirituality,
      _ => _readable(key),
    };

String interestCategoryLabel(L10n l10n, String category) => switch (category) {
      'arts' => l10n.interestCategoryArts,
      'sport' => l10n.interestCategorySport,
      'tech' => l10n.interestCategoryTech,
      'business' => l10n.interestCategoryBusiness,
      'lifestyle' => l10n.interestCategoryLifestyle,
      'knowledge' => l10n.interestCategoryKnowledge,
      'hobbies' => l10n.interestCategoryHobbies,
      'culture' => l10n.interestCategoryCulture,
      _ => _readable(category),
    };

/// `MISSING_SOMEONE` → `Missing someone`, `diy-crafts` → `Diy crafts`.
String _readable(String key) {
  final words = key.replaceAll(RegExp(r'[_\-]+'), ' ').trim().toLowerCase();
  if (words.isEmpty) return key;
  return words[0].toUpperCase() + words.substring(1);
}
