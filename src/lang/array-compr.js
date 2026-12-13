// L026-array-compr: Array comprehensions `[t | body]` (DESIGN.md "The parser", "The AST" and "Evaluation").
//
// The collections leaf reads the first element and the `|`; this leaf reads the body up to `]` and builds the
// `ArrayCompr` node `{term, body}`. Evaluating it runs the body under the environment it was reached in, so a
// variable bound around the comprehension is captured, and collects the head term's value for every way the body
// holds, in that order and with duplicates kept. A body that never holds, or a head term undefined under a body
// environment, contributes nothing, so the value is always an array, `[]` at the least. The pair it yields carries
// the environment it was given unchanged: nothing the body or the head bound leaks out of the comprehension.
//
// A local declared inside the body (`:=`, `some`, `some … in`) shadows a variable of its name bound around the
// comprehension, as OPA's `locals` stage renames it apart. That stage here checks a copy of the program and
// leaves the names as written (L012-assign), so this evaluator does the shadowing itself: when a declaration is
// reached, the outer binding of each name it declares is dropped before the name is bound afresh. A reference
// before the declaration still sees the outer variable, and the declaration's own right side does too. The head
// term sees the body's locals too, so a head reference the `modules` stage resolved to a package rule or an
// import alias of a declared name is read back as the local it is (see `relocalize`).

import { patternNames } from '../core/ast.js';
import { onStageError } from '../core/compile.js';
import { Env } from '../core/env.js';
import { CODES } from '../core/errors.js';
import { evalLiteral, evaluate, match } from '../core/eval.js';
import { defineNode, defineSyntax } from '../core/registry.js';
import { ROOT_DOCUMENTS } from '../core/syntax.js';
import { arrayOf } from '../core/value.js';

/** `[term | body]`: `first` the head term and the `|` already read, `open` the `[` token. */
function parseArrayCompr(p, first, open) {
  const body = p.parseBody(']');
  if (body.length === 0) p.fail('unexpected ] token');
  return { kind: 'ArrayCompr', text: p.text(open), term: first, body };
}

// The names a pattern declares: its variables, and a bare root document (`input := 1` in a query), which
// declares a variable of that name wherever it stands in the pattern.
function declaredNames(term, names = new Set()) {
  patternNames(term).forEach((name) => names.add(name));
  if (isRoot(term)) names.add(term.head.name);
  else if (term.kind === 'ArrayTerm') term.items.forEach((item) => declaredNames(item, names));
  else if (term.kind === 'ObjectTerm') term.entries.forEach(([, value]) => declaredNames(value, names));
  return names;
}

const isRoot = (term) => term.kind === 'Ref' && term.path.length === 0
  && term.head.kind === 'Var' && ROOT_DOCUMENTS.includes(term.head.name);

// A `:=` target with each bare root document in it read as the variable it declares, so matching binds it.
function asPattern(term) {
  if (isRoot(term)) return { kind: 'Var', name: term.head.name, text: term.text };
  if (term.kind === 'ArrayTerm') return { ...term, items: term.items.map(asPattern) };
  if (term.kind === 'ObjectTerm') {
    return { ...term, entries: term.entries.map(([key, value]) => [key, asPattern(value)]) };
  }
  return term;
}

/** `env` with the bindings of `names` dropped, the rest as they were. */
function without(env, names) {
  if (names.size === 0 || ![...names].some((name) => env.isBound(name))) return env;
  let out = Env.of(env.ctx);
  for (const name of env.names().reverse()) {
    if (!names.has(name)) out = out.bind(name, env.lookup(name));
  }
  return out;
}

const isAssign = (literal) => literal.kind === 'Expr' && !literal.negated
  && literal.term.kind === 'Call' && literal.term.args.length === 2
  && (literal.term.infix === ':=' || literal.term.target?.name === 'assign');

// A name no source variable can have, to carry a `with` assignment's right-side value out of its literal.
const CARRIED = '\u0000value';

// `target := value` in the comprehension's body: the right side under the bindings as they stand, then the
// target matched with its own names unbound, so it declares afresh instead of comparing with an outer variable.
// With `with` modifiers the right side is the literal's to evaluate under them, so it is unified with a carried
// variable instead and the value read back from the environments that yields.
function* evalAssign(literal, env) {
  const [target, value] = literal.term.args;
  const names = declaredNames(target);
  const pattern = asPattern(target);
  if (literal.with.length === 0) {
    for (const [val, e] of evaluate(value, env)) yield* match(pattern, val, without(e, names));
    return;
  }
  const carried = { kind: 'Var', name: CARRIED, text: CARRIED };
  const fn = { kind: 'Ref', text: 'eq', head: { kind: 'Var', name: 'eq', text: 'eq' }, path: [] };
  const term = { kind: 'Call', text: literal.text, fn, args: [value, carried], target: { kind: 'builtin', name: 'eq' }, infix: '=' };
  const inner = { kind: 'Expr', text: literal.text, term, negated: false, with: literal.with };
  for (const e of evalLiteral(inner, env)) {
    const val = e.lookup(CARRIED);
    if (val !== undefined) yield* match(pattern, val, without(e, new Set([...names, CARRIED])));
  }
}

// One literal of the comprehension's body. A declaration drops the outer bindings it shadows; every other
// literal is the evaluation core's, `with` and `not` included.
function evalComprLiteral(literal, env) {
  if (isAssign(literal)) return evalAssign(literal, env);
  if (literal.kind === 'Some' && !literal.negated && literal.with.length === 0) {
    return [without(env, new Set(literal.vars.map((v) => v.name)))];
  }
  if (literal.kind === 'SomeIn' && !literal.negated && literal.with.length === 0) {
    // The domain names none of the pattern's variables (the `locals` stage refuses it), so dropping them
    // before the literal runs shadows the outer variables without touching the domain.
    const names = declaredNames(literal.value);
    if (literal.key) declaredNames(literal.key, names);
    return evalLiteral(literal, without(env, names));
  }
  return evalLiteral(literal, env);
}

function* evalComprBody(body, env, index) {
  if (index === body.length) {
    yield env;
    return;
  }
  for (const e of evalComprLiteral(body[index], env)) yield* evalComprBody(body, e, index + 1);
}

// The names the comprehension's body declares at its own level, which its head term sees.
function bodyDeclared(body) {
  const names = new Set();
  for (const literal of body) {
    if (isAssign(literal)) declaredNames(literal.term.args[0], names);
    else if (literal.kind === 'Some') literal.vars.forEach((v) => names.add(v.name));
    else if (literal.kind === 'SomeIn') {
      declaredNames(literal.value, names);
      if (literal.key) declaredNames(literal.key, names);
    }
  }
  return names;
}

// How many ref segments `suffix` (`.a[0].b`) writes, or -1 when it writes none of that shape.
function segmentCount(suffix) {
  let count = 0;
  for (let i = 0; i < suffix.length;) {
    if (suffix[i] === '.') {
      const field = /^\.[A-Za-z_][A-Za-z0-9_]*/.exec(suffix.slice(i));
      if (field === null) return -1;
      i += field[0].length;
    } else if (suffix[i] === '[') {
      let depth = 0;
      let quote = null;
      for (; i < suffix.length; i++) {
        const ch = suffix[i];
        if (quote !== null) {
          if (ch === quote && (quote === '`' || suffix[i - 1] !== '\\')) quote = null;
        } else if (ch === '"' || ch === '`') quote = ch;
        else if (ch === '[') depth++;
        else if (ch === ']' && --depth === 0) break;
      }
      if (depth !== 0) return -1;
      i++;
    } else return -1;
    count++;
  }
  return count;
}

// A ref in the head term whose first name the body declares: the `modules` stage, which resolves a head term
// without the body's locals in scope, may have read it as a package rule or an import alias (`x.a` of a local
// `x` become `data.pkg.x.a`). The segments the source wrote are the last ones of the resolved path, so the ref
// is rebuilt on the local variable with those. A ref already on the local is rebuilt as itself.
function relocalizeRef(node, names) {
  const written = /^[A-Za-z_][A-Za-z0-9_]*/.exec(node.text)?.[0];
  const path = node.path.map((segment) => relocalize(segment, names));
  if (written === undefined || !names.has(written) || node.head.kind !== 'Var') {
    return { ...node, head: relocalize(node.head, names), path };
  }
  const count = segmentCount(node.text.slice(written.length));
  if (count < 0 || count > path.length) return { ...node, path };
  const head = { kind: 'Var', name: written, text: written };
  return { ...node, head, path: path.slice(path.length - count) };
}

// `node`, a term or literal under the head term, with every ref to a name in `names` read as that local. A
// call's function and a `with` target name a function or a document, never a local, so they stand as written.
function relocalize(node, names) {
  if (node === null || typeof node !== 'object') return node;
  if (node.kind === 'Ref') return relocalizeRef(node, names);
  const each = (terms) => terms.map((term) => relocalize(term, names));
  const out = { ...node };
  if (node.kind === 'Call') out.args = each(node.args);
  else if (node.kind === 'ArrayTerm' || node.kind === 'SetTerm') out.items = each(node.items);
  else if (node.kind === 'ObjectTerm') out.entries = node.entries.map((entry) => each(entry));
  else if (node.kind === 'Template') out.parts = node.parts.map((part) => (typeof part === 'string' ? part : relocalize(part, names)));
  else if (node.kind === 'ArrayCompr' || node.kind === 'SetCompr') {
    out.term = relocalize(node.term, names);
    out.body = each(node.body);
  } else if (node.kind === 'ObjectCompr') {
    out.key = relocalize(node.key, names);
    out.value = relocalize(node.value, names);
    out.body = each(node.body);
  } else if (node.kind === 'Expr') out.term = relocalize(node.term, names);
  else if (node.kind === 'SomeIn' || node.kind === 'Every') {
    if (node.key) out.key = relocalize(node.key, names);
    out.value = relocalize(node.value, names);
    out.domain = relocalize(node.domain, names);
    if (node.body) out.body = each(node.body);
  } else if (node.kind === 'And' || node.kind === 'Or') {
    out.left = each(node.left);
    out.right = each(node.right);
  }
  if (node.with?.length > 0) {
    out.with = node.with.map(({ target, value }) => ({ target, value: relocalize(value, names) }));
  }
  return out;
}

// The head term as it is evaluated, readied once a node: relocalized when the body declares a name it may use.
const heads = new WeakMap();
function headOf(node) {
  if (!heads.has(node)) {
    const names = bodyDeclared(node.body);
    heads.set(node, names.size === 0 ? node.term : relocalize(node.term, names));
  }
  return heads.get(node);
}

/** The comprehension's array, paired with the environment it was reached in, unchanged. */
function* evalArrayCompr(node, env) {
  const values = [];
  const term = headOf(node);
  for (const e of evalComprBody(node.body, env, 0)) {
    for (const [value] of evaluate(term, e)) values.push(value);
  }
  yield [arrayOf(values), env];
}

// The `modules` stage's ref checks read a head ref resolved to a package rule or alias as that document, so a
// local of its name declared in the body (`[x[0] | x := [7]]` beside a rule `x`) is refused as an undefined ref
// or a function used as a reference, neither of which OPA raises. Those refusals, and only those, are answered
// here: every error must name a relocalized head ref, and no other ref in the program may spell the same
// document.
function refTextOf(node) {
  const segment = (seg) => {
    if (seg.kind !== 'Scalar') return `[${seg.kind === 'Var' ? seg.name : seg.text ?? ''}]`;
    if (typeof seg.value === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(seg.value)) return `.${seg.value}`;
    return `[${typeof seg.value === 'object' && seg.value !== null ? seg.value.text : JSON.stringify(seg.value)}]`;
  };
  return `data${node.path.map(segment).join('')}`;
}

function collectRefs(node, names, found) {
  if (Array.isArray(node)) return node.forEach((item) => collectRefs(item, names, found));
  if (node === null || typeof node !== 'object') return;
  if (node.kind === 'ArrayCompr') {
    collectRefs(node.term, new Set([...names, ...bodyDeclared(node.body)]), found);
    collectRefs(node.body, names, found);
    return;
  }
  if (node.kind === 'Ref' && node.head.kind === 'Var' && node.head.name === 'data') {
    const written = /^[A-Za-z_][A-Za-z0-9_]*/.exec(node.text)?.[0];
    const count = written === undefined ? -1 : segmentCount(node.text.slice(written.length));
    const local = written !== undefined && names.has(written) && count >= 0
      && (count < node.path.length || ROOT_DOCUMENTS.includes(written));
    found.push({ text: refTextOf(node), local });
  }
  for (const [field, value] of Object.entries(node)) {
    if (field === 'fn') continue;
    if (field === 'with') value.forEach(({ value: term }) => collectRefs(term, names, found));
    else collectRefs(value, names, found);
  }
}

onStageError((stage, error, program) => {
  if (stage !== 'modules' || !Array.isArray(error?.errors) || error.errors.length === 0) return false;
  const found = [];
  const visitRule = (rule) => {
    collectRefs([rule.args, rule.ref, rule.key, rule.value, rule.body], new Set(), found);
    if (rule.else) visitRule(rule.else);
  };
  for (const mod of program.modules) mod.rules.forEach(visitRule);
  collectRefs(program.query, new Set(), found);
  const messages = new Set();
  for (const { text, local } of found) {
    if (!local) continue;
    messages.add(`undefined ref: ${text}`);
    messages.add(`function ${text} used as reference, not called`);
  }
  const elsewhere = new Set(found.filter(({ local }) => !local).map(({ text }) => text));
  return error.errors.every(({ code, message }) => {
    if (code !== CODES.type || !messages.has(message)) return false;
    const named = message.startsWith('undefined ref: ')
      ? message.slice('undefined ref: '.length)
      : message.slice('function '.length, -' used as reference, not called'.length);
    return !elsewhere.has(named);
  });
});

defineSyntax('comprehension', 'array', parseArrayCompr);
defineNode('ArrayCompr', evalArrayCompr);
