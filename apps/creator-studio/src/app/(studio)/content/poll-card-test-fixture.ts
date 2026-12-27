import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';
type Component = typeof import('./PollCard').PollCard;
const source = ts.transpileModule(
  readFileSync(new URL('./PollCard.tsx', import.meta.url), 'utf8'),
  {
    fileName: 'PollCard.tsx',
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const load = compileFunction(source, ['exports', 'require']) as (
  exports: { PollCard: Component },
  dep: (name: string) => unknown,
) => void;
const compiled = {} as { PollCard: Component };
load(compiled, (name) => {
  if (name === 'react/jsx-runtime') return { Fragment, jsx, jsxs };
  throw Error('Unexpected PollCard dependency: ' + name);
});
export const PollCard = compiled.PollCard;
