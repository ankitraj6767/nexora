/// One bookmark collection — the API's `BookmarkService.CollectionView`.
///
/// A collection is a label on bookmark rows, not a resource: it exists while something is saved into it and
/// vanishes when its last bookmark moves out. The unlabelled default has a null [name].
class BookmarkCollection {
  const BookmarkCollection({
    this.name,
    required this.count,
    required this.isDefault,
  });

  final String? name;
  final int count;
  final bool isDefault;

  factory BookmarkCollection.fromJson(Map<String, dynamic> json) =>
      BookmarkCollection(
        name: json['name'] as String?,
        count: (json['count'] as num?)?.toInt() ?? 0,
        isDefault: json['isDefault'] as bool? ?? json['name'] == null,
      );
}

/// The exact authenticated bookmark write receipt. A normal success does not
/// prove a new bookmark was inserted, and an ordinary save may keep any existing label.
class BookmarkWriteReceipt {
  const BookmarkWriteReceipt({
    required this.postId,
    required this.collection,
    required this.savedAt,
    required this.created,
  });
  final String postId;
  final String? collection;
  final DateTime savedAt;
  final bool created;

  static BookmarkWriteReceipt? parseExact(
    Object? data, {
    required String expectedPost,
    required String? expectedCollection,
    required bool preserveExisting,
  }) {
    if (data is! Map<String, dynamic> ||
        data['postId'] != expectedPost ||
        data['created'] is! bool ||
        data['savedAt'] is! String) {
      return null;
    }
    final savedAt = DateTime.tryParse(data['savedAt'] as String);
    final collection = data['collection'];
    if (savedAt == null ||
        !savedAt.isUtc ||
        (collection != null &&
            (collection is! String ||
                collection.isEmpty ||
                collection.length > 60 ||
                collection.trim() != collection)) ||
        (!preserveExisting && collection != expectedCollection)) {
      return null;
    }
    return BookmarkWriteReceipt(
      postId: expectedPost,
      collection: collection as String?,
      savedAt: savedAt,
      created: data['created'] as bool,
    );
  }
}
