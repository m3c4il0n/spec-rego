// L017-else: `else` chains on complete rules and functions (DESIGN.md "Rules and documents").
//
// A chain is tried branch by branch, in source order: the first branch that gives a value gives the
// definition's values, and no later branch is evaluated at all. A branch gives a value when its body holds
// and its head term is defined under some answer of the body (a head with no term written is `true`); a
// `false` value is a value, so it ends the chain as surely as any other. A branch whose body never holds,
// or whose head is undefined under every answer, gives nothing and the next branch is tried. Every value
// of the answering branch is yielded, so the caller (a complete rule set, a function) raises its own
// conflict error when they disagree, and agrees with the other definitions as it always does. When no
// branch answers the definition is undefined, and a `default` beside it answers instead, as before.
//
// A builtin's error inside a branch is that expression's undefined, as the complete leaf reads it in a
// rule: it is set aside (and reported first under strict), whatever the branch had already given stands,
// and a branch that gave nothing for it is passed over for the next. Any other error (a nested rule's
// conflict, recursion, a `with` merge) stops the query and no later branch is tried.
//
// Functions reach the chain through core/definitions.js: `values(rule, env, args, accepts)` is asked only
// when the definition's own head gave no accepted value, with `env` the environment its argument patterns
// matched in, so each else branch's body starts there and reads the arguments by name. A caller that hands
// over a fresh environment with the argument values instead gets the patterns matched here. A call of a
// function with a chain is taken over below, so that a builtin's error in a definition's own body or head
// is its undefined there too, and its else branches are tried, as a complete rule's are.
//
// Complete rules are computed by their own leaf, which reads one else branch and only when the body never
// holds. So a complete definition with a chain is rewritten once the program is compiled, its head value
// becoming an `Else` term that holds the whole chain, main branch first: the complete leaf then collects
// the chain's values exactly as it collects a plain head's, under its cache, its demand trampoline and
// its conflict error, and a chain that answers nothing leaves the rule undefined for its default.

import { afterStages } from '../core/compile.js';
import { agreedValue, defaultValue, definitionValues } from '../core/definitions.js';
import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody, evaluate, intercept, match } from '../core/eval.js';
import { defineNode, defineRule } from '../core/registry.js';
import { nodeAt } from '../core/rule-tree.js';
import { refPathText } from '../core/text.js';

const anyValue = () => true;

// Builtin errors already set aside, so a strict error rethrown through a caller's own guard is not
// recorded twice.
const noted = new WeakSet();

function isBuiltinError(err) {
  return err instanceof RegoError && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
}

// A builtin's error in a branch: set aside, and under strict it stops the query as itself.
function noteBuiltinError(ctx, err) {
  if (!noted.has(err) && !ctx.builtinErrors.includes(err)) {
    noted.add(err);
    ctx.builtinErrors.push(err);
  }
  if (ctx.strict) throw err;
}

// The head values of `branch` under one answer `env` of its body: `true` for a branch with no head term,
// and nothing for a head term that is undefined there, a builtin's error included.
function* headValues(branch, env) {
  if (branch.value === null) {
    yield true;
    return;
  }
  try {
    for (const [value] of evaluate(branch.value, env)) yield value;
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    noteBuiltinError(env.ctx, err);
  }
}

// Every value `branch` gives starting from `start`, in evaluation order: its body answers in turn, each
// giving its head's values. A builtin's error in the body ends the branch with whatever it already gave.
function* branchValues(branch, start) {
  try {
    for (const env of evalBody(branch.body, start)) yield* headValues(branch, env);
  } catch (err) {
    if (!isBuiltinError(err)) throw err;
    noteBuiltinError(start.ctx, err);
  }
}

// The values of the chain `branches` starting from `start`: the first branch that gives an accepted
// value gives all of its accepted values, and the branches after it are never evaluated.
function* chainValues(branches, start, accepts) {
  for (const branch of branches) {
    let answered = false;
    for (const value of branchValues(branch, start)) {
      if (!accepts(value)) continue;
      answered = true;
      yield value;
    }
    if (answered) return;
  }
}

// The variable names a term mentions, a root document's name aside.
function mentionedVars(node, out) {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) mentionedVars(item, out);
    return;
  }
  if (node.kind === 'Var') {
    if (node.name !== 'data' && node.name !== 'input') out.add(node.name);
    return;
  }
  for (const child of Object.values(node)) mentionedVars(child, out);
}

// The environments an else branch of `rule` starts from: `env` as the caller matched the arguments in
// it, or, when the caller hands over the argument values with none of the patterns' variables bound,
// the environments matching the patterns against `args`.
function* startEnvs(rule, env, args) {
  const patterns = rule.args ?? [];
  const names = new Set();
  mentionedVars(patterns, names);
  const matched = args === null || args === undefined || patterns.length === 0
    || [...names].some((name) => env.isBound(name));
  if (matched) {
    yield env;
    return;
  }
  yield* matchPatterns(patterns, args, env, 0);
}

function* matchPatterns(patterns, args, env, index) {
  if (index === patterns.length) {
    yield env;
    return;
  }
  for (const bound of match(patterns[index], args[index], env)) {
    yield* matchPatterns(patterns, args, bound, index + 1);
  }
}

// The branches of `rule`'s chain after `rule` itself, in source order.
function elseBranches(rule) {
  const branches = [];
  for (let branch = rule.else; branch !== null && branch !== undefined; branch = branch.else) {
    branches.push(branch);
  }
  return branches;
}

/**
 * values(rule, env, args, accepts): the values of `rule`'s else chain, an iterable. `env` is the
 * environment the definition starts from (a function's arguments already matched in it), `args` a
 * function's argument values or null, and `accepts` tells a value the caller can take: a branch that
 * gives only refused values counts as giving nothing, and the next branch is tried.
 */
function* values(rule, env, args = null, accepts = anyValue) {
  const branches = elseBranches(rule);
  for (const start of startEnvs(rule, env, args)) yield* chainValues(branches, start, accepts);
}

// The chain's values with the rule they are attributed to in a conflict message: the definition itself,
// whose head location every branch shares, as OPA copies the head into each else rule.
function* entries(rule, env, args = null) {
  for (const value of values(rule, env, args)) yield [value, rule];
}

defineRule('else', { values, entries });

// The values one function definition gives on the argument values `args`, its argument patterns matched
// first. A builtin's error before it gave any value is its undefined, so its else chain is tried; one
// after a value leaves that value standing and no else branch is tried.
function* functionDefinitionValues(rule, args, ctx) {
  for (const env of matchPatterns(rule.args ?? [], args, Env.of(ctx), 0)) {
    let answered = false;
    try {
      for (const value of definitionValues(rule, env, args, anyValue)) {
        answered = true;
        yield value;
      }
    } catch (err) {
      if (!isBuiltinError(err)) throw err;
      noteBuiltinError(ctx, err);
      if (!answered && rule.else !== null) yield* values(rule, env, args);
    }
  }
}

// Calls of else functions under way in a context, so a cycle the compiler cannot see is the recursion
// error rather than the stack's, as the functions leaf guards its own calls.
const callDepths = new WeakMap();

// The one value of the function `ruleSet` on `args` under `ctx`, or undefined: its definitions must
// agree, and its default answers when none of them does.
function elseFunctionValue(ruleSet, args, ctx) {
  const depth = (callDepths.get(ctx) ?? 0) + 1;
  if (depth > 100) throw regoError(CODES.recursion, `function ${refPathText(ruleSet.path)} is recursive`);
  callDepths.set(ctx, depth);
  try {
    const what = `function ${refPathText(ruleSet.path)} produced conflicting values for the same inputs`;
    const agreed = agreedValue(ruleSet, what, ctx, (rule) => functionDefinitionValues(rule, args, ctx));
    return agreed === undefined ? defaultValue(ruleSet, ctx) : agreed;
  } finally {
    callDepths.set(ctx, depth - 1);
  }
}

// Every tuple of the argument terms' values, left to right, each with the environment that bound it.
function* argumentTuples(terms, env, index, acc) {
  if (index === terms.length) {
    yield [acc, env];
    return;
  }
  for (const [value, bound] of evaluate(terms[index], env)) {
    yield* argumentTuples(terms, bound, index + 1, [...acc, value]);
  }
}

// A call of a function with an else chain, as the functions leaf reads a call: the arguments' values in
// turn, the function's one value for each, and an output argument matched against it answering `true`.
function* elseFunctionCall(call, ruleSet, env) {
  const arity = ruleSet.rules[0]?.args?.length ?? ruleSet.default?.args?.length ?? 0;
  if (call.args.length !== arity && call.args.length !== arity + 1) return;
  const output = call.args.length === arity + 1 ? call.args[arity] : null;
  for (const [args, bound] of argumentTuples(call.args.slice(0, arity), env, 0, [])) {
    const value = elseFunctionValue(ruleSet, args, bound.ctx);
    if (value === undefined) continue;
    if (output === null) yield [value, bound];
    else for (const matched of match(output, value, bound)) yield [true, matched];
  }
}

intercept('node', 'Call', (call, env, next) => {
  if (call.target?.kind !== 'function') return next();
  const ruleSet = nodeAt(env.ctx.program.tree, call.target.path)?.rules;
  const chained = ruleSet?.kind === 'function' && ruleSet.rules.some((rule) => rule.else !== null);
  return chained ? elseFunctionCall(call, ruleSet, env) : next();
});

// The `Else` term a complete definition's head becomes: its chain's values under a fresh environment of
// the context, as a rule body starts. The term holds the branches as {value, body} pairs, main first.
function* evalElse(term, env) {
  for (const value of chainValues(term.branches, Env.of(env.ctx), anyValue)) yield [value, env];
}

defineNode('Else', evalElse);

// A complete definition with an else chain, rewritten to answer through its chain whole. The rule keeps
// its ref, kind, module and line, so the tree, the cache and a conflict message name it as written.
function rewriteComplete(rule) {
  const branches = [{ value: rule.value, body: rule.body }];
  for (const branch of elseBranches(rule)) branches.push({ value: branch.value, body: branch.body });
  rule.value = { kind: 'Else', text: rule.text, branches };
  rule.body = [];
  rule.else = null;
}

afterStages((program) => {
  for (const mod of program.modules) {
    for (const rule of mod.rules) {
      if (rule.kind === 'complete' && !rule.default && rule.else !== null) rewriteComplete(rule);
    }
  }
});
