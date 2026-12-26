import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import {
  createElement,
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { Fragment as jsxFragment, jsx, jsxs } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';

type PrivacyFormComponent = typeof import('./PrivacyForm').PrivacyForm;
const updatePrivacySettings = vi.fn();
const translate = createTranslator('en', en);

// Next handles JSX in the app; the Node Vitest suite preserves it. Compile the actual component
// locally and render it with real React, substituting only its locale and network boundaries.
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PrivacyForm.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PrivacyForm.tsx',
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  },
);
const dependencies: Record<string, unknown> = {
  react: { useEffect, useId, useMemo, useRef, useState, useTransition },
  'react/jsx-runtime': { Fragment: jsxFragment, jsx, jsxs },
  '@/i18n/client': { useT: () => translate },
  '@/app/_analytics/AnalyticsProvider': { useAnalytics: () => ({ withdrawAnalytics: vi.fn() }) },
  '../settings-actions': { updatePrivacySettings },
  '../security/step-up-actions': { verifyCurrentStepUpScope: vi.fn() },
};
const compiled = {} as { PrivacyForm: PrivacyFormComponent };
const load = compileFunction(outputText, ['exports', 'require']) as (
  exports: typeof compiled,
  require: (specifier: string) => unknown,
) => void;
load(compiled, (specifier) => {
  if (!(specifier in dependencies)) throw new Error(`Unexpected dependency: ${specifier}`);
  return dependencies[specifier];
});
const { PrivacyForm } = compiled;

const settings = [
  {
    key: 'privacy.profile.suggest_to_others',
    kind: 'BOOLEAN',
    value: 'true',
    defaultValue: 'true',
    explicit: false,
  },
  {
    key: 'privacy.profile.searchability',
    kind: 'LEVEL',
    value: 'FRIENDS',
    defaultValue: 'EVERYONE',
    explicit: true,
  },
  {
    key: 'privacy.profile.birthday_visibility',
    kind: 'LEVEL',
    value: 'NO_ONE',
    defaultValue: 'NO_ONE',
    explicit: false,
  },
  {
    key: 'privacy.fixture.preference',
    kind: 'BOOLEAN',
    value: 'false',
    defaultValue: 'true',
    explicit: true,
  },
] satisfies Parameters<PrivacyFormComponent>[0]['settings'];

function render(minor: boolean, formCount = 1) {
  return renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      ...Array.from({ length: formCount }, (_, index) =>
        createElement(PrivacyForm, {
          key: index,
          userId: 'fixture-owner',
          binding: 'fixture-binding',
          settings,
          minor,
        }),
      ),
    ),
  );
}

function attr(tag: string, name: string) {
  return new RegExp(`\\s${name}="([^"]+)"`).exec(tag)?.[1];
}

function control(markup: string, kind: 'input' | 'select', index: number) {
  const matches = [...markup.matchAll(new RegExp(`<${kind}\\b[^>]*>`, 'g'))];
  const tag = matches[index]?.[0];
  if (!tag) throw new Error(`Missing ${kind} ${index}`);
  return tag;
}

function describedText(markup: string, tag: string) {
  return (attr(tag, 'aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => {
      const paragraphs = [...markup.matchAll(/(<p\b[^>]*>)([^<]+)<\/p>/g)];
      const matches = paragraphs.filter((paragraph) => attr(paragraph[1] ?? '', 'id') === id);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.[1]).not.toContain('hidden');
      return matches[0]?.[2];
    });
}

const htmlText = (text: string) => renderToStaticMarkup(createElement(Fragment, null, text));

describe('privacy form native control descriptions', () => {
  it('associates an inherited checkbox with its existing consequence and default copy', () => {
    const markup = render(false);
    const tag = control(markup, 'input', 0);
    expect(tag).toContain('checked=""');
    expect(tag).toContain('disabled=""');
    expect(describedText(markup, tag)).toEqual([
      htmlText(en.privacySettings.copy.profile_suggest_to_others.hint),
      htmlText(en.privacySettings.usingDefault),
    ]);
    expect(updatePrivacySettings).not.toHaveBeenCalled();
  });

  it('describes an explicit select by its hint alone and preserves selected value', () => {
    const markup = render(false);
    const tag = control(markup, 'select', 0);
    expect(describedText(markup, tag)).toEqual([
      htmlText(en.privacySettings.copy.profile_searchability.hint),
    ]);
    expect(markup).toContain('<option value="FRIENDS" selected=""');
    expect(tag).toContain('disabled=""'); // pre-hydration gate; the mounted editor tests enable it.
  });

  it('retains minor lock copy and inherited state on the disabled birthday control', () => {
    const markup = render(true);
    const tag = control(markup, 'select', 1);
    expect(tag).toContain('disabled=""');
    expect(describedText(markup, tag)).toEqual([
      htmlText(en.privacySettings.copy.profile_birthday_visibility.hint),
      htmlText(en.settings.profilePage.birthday.minorLocked),
      htmlText(en.privacySettings.usingDefault),
    ]);
    expect(markup).toContain('<option value="NO_ONE" selected=""');
  });

  it('does not reference omitted text for an explicit control without a hint', () => {
    const markup = render(false);
    const tag = control(markup, 'input', 1);
    expect(tag).not.toContain('checked');
    expect(attr(tag, 'aria-describedby')).toBeUndefined();
  });

  it('keeps labels and descriptions local to each simultaneously rendered form', () => {
    const markup = render(true, 2);
    const ids = [...markup.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);

    for (const tag of markup.match(/<(input|select)\b[^>]*>/g) ?? []) {
      const id = attr(tag, 'id');
      expect(id).toBeTruthy();
      const labels = (markup.match(/<label\b[^>]*>/g) ?? []).filter(
        (label) => attr(label, 'for') === id,
      );
      expect(labels).toHaveLength(1);
      describedText(markup, tag);
    }
  });
});
