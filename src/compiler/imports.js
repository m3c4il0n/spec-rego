// L016-imports: Imports: `import data.…` and `import input.…`, with and without `as`, the no-op imports
// (`rego.v1`, `future.keywords.*`), their compile errors (DESIGN.md "Compile stages" and "Leaves").
//
// The `modules` stage already resolves a `data` import's name to its ref (and gives it precedence over a rule of
// the same package), so this stage leaves those imports to it. An `input` import it does not resolve, so here
// every mention of an imported name is rewritten to the `input.…` ref it stands for, save where a local of that
// name (a function argument, a `:=`/`some`/`some … in`/`every` declaration) shadows it, as OPA's
// rewriteImports does. The errors are OPA's: an import path that is not a ground `data`/`input` ref, a
// `future.keywords.*` naming no keyword, or a `rego.*` naming no version is the parser's
// `unexpected import path, must begin with one of: {data, future, input, rego}, got: …`; two document imports
// of one name in a module are `import must not shadow <the first import>`. The no-op imports bind no name, so
// they shadow nothing and are shadowed by nothing, and they combine freely (`rego.v1` with `rego.v2`, either
// with a `future.keywords.*`). An unused import, and one shadowing a rule or a builtin, is no error: the
// imported name simply wins where it is mentioned.

import { CODES, compileErrors, regoError } from '../core/errors.js';
import { defineStage } from '../core/registry.js';
import { KEYWORDS } from '../core/syntax.js';
import { textOf } from '../core/text.js';

const FUTURE_KEYWORDS = new Set(['in', 'every', 'if', 'contains', 'not', 'and', 'or']);
const KEYWORD_SET = new Set(KEYWORDS);
const IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

// The Rego text of a ground term, as OPA's ast term String() writes it.
function termText(term) {
  switch (term.kind) {
    case 'Scalar':
      return textOf(term.value);
    case 'ArrayTerm':
      return `[${term.items.map(termText).join(', ')}]`;
    case 'SetTerm':
      return term.items.length === 0 ? 'set()' : `{${term.items.map(termText).join(', ')}}`;
    case 'ObjectTerm':
      return `{${term.entries.map(([k, v]) => `${termText(k)}: ${termText(v)}`).join(', ')}}`;
    case 'Template':
      return textOf(term.parts.filter((p) => typeof p === 'string').join(''));
    case 'Var':
      return term.name;
    case 'Ref':
      return refText(term);
    default:
      return term.text;
  }
}

// The Rego text of a ref: a plain identifier segment that is no keyword is dotted, every other is bracketed.
function refText(ref) {
  const seg = (s) => (s.kind === 'Scalar' && typeof s.value === 'string' && IDENT.test(s.value)
    && !KEYWORD_SET.has(s.value) ? `.${s.value}` : `[${termText(s)}]`);
  return ref.head.name + ref.path.map(seg).join('');
}

const importText = (imp) => `import ${refText(imp.path)}${imp.alias === null ? '' : ` as ${imp.alias}`}`;

function unexpectedPath(imp) {
  const got = refText(imp.path);
  throw regoError(CODES.parse, `unexpected import path, must begin with one of: {data, future, input, rego}, got: ${got}`);
}

// Whether a term is ground: no variable, ref, call or comprehension anywhere in it.
function isGround(term) {
  switch (term.kind) {
    case 'Scalar':
      return true;
    case 'ArrayTerm':
    case 'SetTerm':
      return term.items.every(isGround);
    case 'ObjectTerm':
      return term.entries.every(([k, v]) => isGround(k) && isGround(v));
    case 'Template':
      return term.parts.every((p) => typeof p === 'string');
    default:
      return false;
  }
}

// One import read: {imp, name, doc} for a document import (doc 'data' or 'input'), {imp, name: null} for a
// no-op import. A path OPA's parser refuses throws its parse error here, the parser leaf having let it through.
function readImport(imp) {
  const head = imp.path.head.name;
  const segs = imp.path.path.map((s) => (s.kind === 'Scalar' && typeof s.value === 'string' ? s.value : null));
  if (head === 'future') {
    const ok = segs[0] === 'keywords' && (segs.length === 1 || (segs.length === 2 && FUTURE_KEYWORDS.has(segs[1])));
    if (!ok) unexpectedPath(imp);
    return { imp, name: null, doc: null };
  }
  if (head === 'rego') {
    if (!(segs.length === 1 && (segs[0] === 'v1' || segs[0] === 'v2'))) unexpectedPath(imp);
    return { imp, name: null, doc: null };
  }
  if (head !== 'data' && head !== 'input') unexpectedPath(imp);
  if (!imp.path.path.every(isGround)) unexpectedPath(imp);
  const last = segs[segs.length - 1];
  const name = imp.alias ?? (imp.path.path.length === 0 ? head : last);
  if (name === null) unexpectedPath(imp);
  return { imp, name, doc: head };
}

// The variable names a pattern declares: a variable, an array's items, an object's values.
function patternVars(term, out) {
  if (term === null || term === undefined) return;
  if (term.kind === 'Var') out.add(term.name);
  else if (term.kind === 'ArrayTerm' || term.kind === 'SetTerm') term.items.forEach((t) => patternVars(t, out));
  else if (term.kind === 'ObjectTerm') term.entries.forEach(([, v]) => patternVars(v, out));
}

// The names a body declares at its own level, which shadow an import of the same name throughout the body.
function bodyLocals(body, out) {
  for (const lit of body) {
    if (lit.kind === 'Expr' && lit.term.kind === 'Call' && lit.term.infix === ':=') {
      patternVars(lit.term.args[0], out);
    } else if (lit.kind === 'Some') {
      lit.vars.forEach((v) => out.add(v.name));
    } else if (lit.kind === 'SomeIn' || lit.kind === 'Every') {
      patternVars(lit.key, out);
      patternVars(lit.value, out);
    }
  }
  return out;
}

// The ref an imported name stands for, extended by the segments written after the name.
function importedRef(path, extra, text) {
  return {
    kind: 'Ref',
    text,
    head: { kind: 'Var', name: path.head.name, text: path.head.name },
    path: [...path.path, ...extra],
  };
}

function rewriteTerm(term, ctx) {
  if (term === null || term === undefined) return term;
  const alias = (name) => (ctx.locals.has(name) ? undefined : ctx.aliases.get(name));
  switch (term.kind) {
    case 'Var': {
      const path = alias(term.name);
      return path === undefined ? term : importedRef(path, [], term.text);
    }
    case 'Ref': {
      const path = term.path.map((s) => rewriteTerm(s, ctx));
      const target = term.head.kind === 'Var' ? alias(term.head.name) : undefined;
      if (target !== undefined) return importedRef(target, path, term.text);
      return { ...term, head: rewriteTerm(term.head, ctx), path };
    }
    case 'Call':
      return {
        ...term,
        fn: rewriteTerm(term.fn, ctx),
        args: term.args.map((a) => rewriteTerm(a, ctx)),
      };
    case 'ArrayTerm':
    case 'SetTerm':
      return { ...term, items: term.items.map((t) => rewriteTerm(t, ctx)) };
    case 'ObjectTerm':
      return { ...term, entries: term.entries.map(([k, v]) => [rewriteTerm(k, ctx), rewriteTerm(v, ctx)]) };
    case 'ArrayCompr':
    case 'SetCompr':
    case 'ObjectCompr': {
      const inner = { aliases: ctx.aliases, locals: bodyLocals(term.body, new Set(ctx.locals)) };
      const body = term.body.map((lit) => rewriteLiteral(lit, inner));
      if (term.kind === 'ObjectCompr') {
        return { ...term, key: rewriteTerm(term.key, inner), value: rewriteTerm(term.value, inner), body };
      }
      return { ...term, term: rewriteTerm(term.term, inner), body };
    }
    case 'Template':
      return { ...term, parts: term.parts.map((p) => (typeof p === 'string' ? p : rewriteTerm(p, ctx))) };
    default:
      return term;
  }
}

function rewriteLiteral(lit, ctx) {
  const withMods = (lit.with ?? []).map((m) => ({ target: rewriteTerm(m.target, ctx), value: rewriteTerm(m.value, ctx) }));
  const done = { ...lit, with: withMods };
  switch (lit.kind) {
    case 'Expr':
      done.term = rewriteTerm(lit.term, ctx);
      break;
    case 'SomeIn':
      done.domain = rewriteTerm(lit.domain, ctx);
      break;
    case 'Every': {
      done.domain = rewriteTerm(lit.domain, ctx);
      const locals = new Set(ctx.locals);
      patternVars(lit.key, locals);
      patternVars(lit.value, locals);
      done.body = rewriteBody(lit.body, { aliases: ctx.aliases, locals });
      break;
    }
    case 'And':
    case 'Or':
      done.left = rewriteBody(lit.left, ctx);
      done.right = rewriteBody(lit.right, ctx);
      break;
    default:
      if (Array.isArray(lit.body)) done.body = rewriteBody(lit.body, ctx);
      break;
  }
  return done;
}

function rewriteBody(body, ctx) {
  const inner = { aliases: ctx.aliases, locals: bodyLocals(body, new Set(ctx.locals)) };
  return body.map((lit) => rewriteLiteral(lit, inner));
}

function rewriteRule(rule, aliases, inherited) {
  const locals = bodyLocals(rule.body, new Set(inherited));
  (rule.args ?? []).forEach((a) => patternVars(a, locals));
  const ctx = { aliases, locals };
  rule.ref = { ...rule.ref, path: rule.ref.path.map((s) => rewriteTerm(s, ctx)) };
  if (rule.key) rule.key = rewriteTerm(rule.key, ctx);
  if (rule.value) rule.value = rewriteTerm(rule.value, ctx);
  rule.body = rule.body.map((lit) => rewriteLiteral(lit, ctx));
  if (rule.else) rewriteRule(rule.else, aliases, locals);
}

/**
 * The `imports` stage: every module's imports read and checked, and each `input` import's name rewritten to
 * its ref throughout the module. Throws one RegoError: a parse error for a path OPA's parser refuses, else
 * the compile error of the first import that shadows an earlier import of the same name.
 */
export function resolveImports(program) {
  const read = program.modules.map((mod) => ({ mod, imports: (mod.imports ?? []).map(readImport) }));
  const ordered = read
    .map((entry, idx) => ({ ...entry, file: `module-${idx}.rego` }))
    .sort((a, b) => (a.file < b.file ? -1 : 1));
  for (const { imports } of ordered) {
    const seen = new Map();
    for (const entry of imports) {
      if (entry.name === null) continue;
      const first = seen.get(entry.name);
      if (first !== undefined) {
        throw compileErrors([{ code: CODES.compile, message: `import must not shadow ${importText(first.imp)}` }]);
      }
      seen.set(entry.name, entry);
    }
  }
  for (const { mod, imports } of read) {
    const aliases = new Map(
      imports.filter((e) => e.doc === 'input').map((e) => [e.name, e.imp.path]),
    );
    if (aliases.size === 0) continue;
    for (const rule of mod.rules) rewriteRule(rule, aliases, new Set());
  }
}

defineStage('imports', resolveImports);
