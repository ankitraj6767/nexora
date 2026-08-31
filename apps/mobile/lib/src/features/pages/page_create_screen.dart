import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// Creates a page.
///
/// Created as a **draft**, and the screen says so: a draft answers `404` to anybody without a role on it, so
/// an unlaunched brand is indistinguishable from an unclaimed slug. That is deliberate, and it means the page
/// is safe to set up before announcing it.
class PageCreateScreen extends StatefulWidget {
  const PageCreateScreen({super.key});

  @override
  State<PageCreateScreen> createState() => _PageCreateScreenState();
}

class _PageCreateScreenState extends State<PageCreateScreen> {
  final _formKey = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _slug = TextEditingController();
  final _description = TextEditingController();

  String? _category;
  bool _saving = false;
  bool _slugEdited = false;

  static const _categories = [
    'Business',
    'Creator',
    'Public figure',
    'Organisation',
    'Brand',
    'Community group',
    'Other',
  ];

  @override
  void initState() {
    super.initState();
    _name.addListener(() {
      if (_slugEdited) return;
      _slug.text = _name.text
          .toLowerCase()
          .replaceAll(RegExp(r'[^a-z0-9\s-]'), '')
          .trim()
          .replaceAll(RegExp(r'[\s_]+'), '-')
          .replaceAll(RegExp('-+'), '-');
    });
  }

  @override
  void dispose() {
    _name.dispose();
    _slug.dispose();
    _description.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    setState(() => _saving = true);
    try {
      final page = await NexoraScope.of(context).pages.create(
            name: _name.text.trim(),
            slug: _slug.text.trim(),
            description: _description.text.trim().isEmpty ? null : _description.text.trim(),
            category: _category,
          );
      if (!mounted) return;
      context.pushReplacement('/pages/${page.id}');
      showMessage(context, 'Page created as a draft');
    } catch (error) {
      if (!mounted) return;
      setState(() => _saving = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.pagesCreate),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _saving ? null : _submit,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _saving
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : const Text('Create'),
            ),
          ),
        ],
      ),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.all(Space.x16),
          children: [
            TextFormField(
              controller: _name,
              maxLength: 80,
              enabled: !_saving,
              textCapitalization: TextCapitalization.words,
              decoration: const InputDecoration(labelText: 'Page name', counterText: ''),
              validator: (value) =>
                  (value?.trim().isEmpty ?? true) ? 'Give the page a name.' : null,
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _slug,
              maxLength: 60,
              enabled: !_saving,
              onChanged: (_) => _slugEdited = true,
              decoration: const InputDecoration(
                labelText: 'Address',
                prefixText: 'nexora.app/pages/',
                counterText: '',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.isEmpty) return 'Pick an address.';
                if (!RegExp(r'^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$').hasMatch(text)) {
                  return 'Use lowercase letters, numbers and hyphens.';
                }
                return null;
              },
            ),
            const SizedBox(height: Space.x16),
            DropdownButtonFormField<String>(
              initialValue: _category,
              decoration: const InputDecoration(labelText: 'Category'),
              items: [
                for (final category in _categories)
                  DropdownMenuItem(value: category, child: Text(category)),
              ],
              onChanged: _saving ? null : (value) => setState(() => _category = value),
            ),
            const SizedBox(height: Space.x16),
            TextFormField(
              controller: _description,
              maxLines: 4,
              maxLength: 500,
              enabled: !_saving,
              textCapitalization: TextCapitalization.sentences,
              decoration: const InputDecoration(
                labelText: 'What is this page for?',
                alignLabelWithHint: true,
              ),
            ),
            const SizedBox(height: Space.x24),
            Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.surfaceSunken,
                borderRadius: BorderRadius.circular(Radii.md),
              ),
              child: Row(
                children: [
                  Icon(Icons.info_outline, size: 16, color: colors.textMuted),
                  const SizedBox(width: Space.x8),
                  Expanded(
                    child: Text(
                      'Your page starts as a draft. Nobody else can see it — or tell that the address is '
                      'taken — until you publish it.',
                      style: TextStyle(color: colors.textMuted, fontSize: 12, height: 1.4),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
