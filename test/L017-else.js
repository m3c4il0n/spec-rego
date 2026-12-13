// L017-else: `else` chains on complete rules and functions (DESIGN.md "Rules and documents"). The first
// branch that gives a value answers, `false` included, and no later branch is evaluated; a branch whose
// body never holds or whose head is undefined is passed over, and a chain that answers nothing leaves
// the definition undefined for its default.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('a complete chain is tried in order, three branches deep', () => {
  const modules = ['package test\np := 1 if { input.x == 1 } else := 2 if { input.x == 2 } else := 3'];
  assert.equal(run(modules, 'x := data.test.p', { input: '{"x":1}' }), bound('x := data.test.p', '1'));
  assert.equal(run(modules, 'x := data.test.p', { input: '{"x":2}' }), bound('x := data.test.p', '2'));
  assert.equal(run(modules, 'x := data.test.p', { input: '{"x":3}' }), bound('x := data.test.p', '3'));
  const nested = ['package test\np.q := 1 if { false } else := 2 if { false } else := 3'];
  assert.equal(run(nested, 'x := data.test.p.q'), bound('x := data.test.p.q', '3'));
  assert.equal(run(nested, 'x := data.test'), bound('x := data.test', '{"p":{"q":3}}'));
});

test('false is a value, an undefined head is not, and later branches are not evaluated', () => {
  const falsy = ['package test\np := false if { true } else := 1'];
  assert.equal(run(falsy, 'x := data.test.p'), bound('x := data.test.p', 'false'));
  const headless = ['package test\np := input.x if { true } else := 1'];
  assert.equal(run(headless, 'x := data.test.p'), bound('x := data.test.p', '1'));
  const later = ['package test\np := 1 if { true } else := input.a[_]'];
  assert.equal(run(later, 'x := data.test.p', { input: '{"a":[1,2]}' }), bound('x := data.test.p', '1'));
  const bool = ['package test\np if { false } else if { false } else if { true }'];
  assert.equal(run(bool, 'x := data.test.p'), bound('x := data.test.p', 'true'));
});

test('a chain that answers nothing leaves the default to answer', () => {
  const modules = ['package test\ndefault p := 9\np := 1 if { false } else := 2 if { false }'];
  assert.equal(run(modules, 'x := data.test.p'), bound('x := data.test.p', '9'));
  const answered = ['package test\ndefault p := 9\np := 1 if { false } else := 2'];
  assert.equal(run(answered, 'x := data.test.p'), bound('x := data.test.p', '2'));
  const fn = ['package test\ndefault f(x) := 0\nf(x) := 1 if { x == 1 } else := 2 if { x == 2 }'];
  assert.equal(run(fn, 'x := data.test.f(3)'), bound('x := data.test.f(3)', '0'));
  assert.equal(run(fn, 'x := data.test.f(2)'), bound('x := data.test.f(2)', '2'));
});

test('a function chain reads its arguments, and its patterns still gate every branch', () => {
  const modules = ['package test\nf(x) := "large" if { x > 100 } else := "small" if { x > 10 } else := "tiny"'];
  assert.equal(run(modules, 'x := data.test.f(101)'), bound('x := data.test.f(101)', '"large"'));
  assert.equal(run(modules, 'x := data.test.f(50)'), bound('x := data.test.f(50)', '"small"'));
  assert.equal(run(modules, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '"tiny"'));
  const pattern = ['package test\nf(1) := "one" if { true } else := "other"'];
  assert.equal(run(pattern, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '"one"'));
  assert.equal(run(pattern, 'x := data.test.f(2)'), '[]');
  const composite = ['package test\nf([a, b]) := a if { a > 10 } else := b'];
  assert.equal(run(composite, 'x := data.test.f([1, 2])'), bound('x := data.test.f([1, 2])', '2'));
});

test('the output argument, and several definitions agreeing through their chains', () => {
  const modules = ['package test\nf(x) := 1 if { x == 1 } else := 2'];
  assert.equal(
    run(modules, 'data.test.f(2, y)'),
    '[{"bindings":{"y":2},"expressions":[{"text":"data.test.f(2, y)","value":true}]}]',
  );
  assert.equal(run(modules, 'data.test.f(1, 2)'), '[]');
  const two = ['package test\np := 1 if { false } else := 2 if { false } else := 3\np := 3'];
  assert.equal(run(two, 'x := data.test.p'), bound('x := data.test.p', '3'));
});

test('values that disagree inside a branch, or with another definition, conflict', () => {
  const branch = ['package test\np := 1 if { false } else := input.a[_]'];
  assert.throws(
    () => run(branch, 'x := data.test.p', { input: '{"a":[1,2]}' }),
    (err) => err.code === 'eval_conflict_error'
      && err.message.startsWith('rule data.test.p produced conflicting values'),
  );
  const fnBranch = ['package test\nf(x) := 1 if { false } else := input.a[_]'];
  assert.throws(
    () => run(fnBranch, 'x := data.test.f(0)', { input: '{"a":[1,2]}' }),
    (err) => err.code === 'eval_conflict_error'
      && err.message.startsWith('function data.test.f produced conflicting values for the same inputs'),
  );
  const across = ['package test\np := 1 if { false } else := 2\np := 3'];
  assert.throws(
    () => run(across, 'x := data.test.p'),
    (err) => err.code === 'eval_conflict_error'
      && err.message === 'rule data.test.p produced conflicting values:\n'
        + '  2 at module-0.rego:2\n  3 at module-0.rego:3',
  );
});

test('a builtin error in a branch is its undefined, and strict reports it', () => {
  const modules = ['package test\np := 1 if { false } else := 1 / 0 if { true } else := 3'];
  assert.equal(run(modules, 'x := data.test.p'), bound('x := data.test.p', '3'));
  assert.throws(
    () => run(modules, 'x := data.test.p', { strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
  const fn = ['package test\nf(x) := 1 if { y := 1 / 0; y > 0 } else := 2'];
  assert.equal(run(fn, 'x := data.test.f(0)'), bound('x := data.test.f(0)', '2'));
});
