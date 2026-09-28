/// One bookmark collection — the API's `BookmarkService.CollectionView`.
///
/// A collection is a label on bookmark rows, not a resource: it exists while something is saved into it and
/// vanishes when its last bookmark moves out. The unlabelled default has a null [name].
class BookmarkCollection {
  const BookmarkCollection({this.name, required this.count, required this.isDefault});

  final String? name;
  final int count;
  final bool isDefault;

  factory BookmarkCollection.fromJson(Map<String, dynamic> json) => BookmarkCollection(
        name: json['name'] as String?,
        count: (json['count'] as num?)?.toInt() ?? 0,
        isDefault: json['isDefault'] as bool? ?? json['name'] == null,
      );
}
