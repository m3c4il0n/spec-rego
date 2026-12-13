// L016-imports: imports (DESIGN.md "Compile stages"). Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, extra = {}) => rego({ modules, query: 'x := data.test.p', ...extra });
const bound = (value) => `[{"bindings":{"x":${value}},"expressions":[{"text":"x := data.test.p","value":true}]}]`;

function fails(modules, code, message, extra = {}) {
  assert.throws(() => run(modules, extra), (err) => {
    assert.deepEqual([err.name, err.code, err.message], ['RegoError', code, message]);
    return true;
  });
}

test('an input import, with and without as, names the ref it stands for', () => {
  const input = '{"user":{"name":"ada","roles":["admin"]},"limit":3}';
  assert.equal(run(['package test\nimport input.user\np := user.name'], { input }), bound('"ada"'));
  assert.equal(run(['package test\nimport input.user as u\np := u.roles[0]'], { input }), bound('"admin"'));
  assert.equal(run(['package test\nimport input.limit\np := limit + 1'], { input }), bound('4'));
  assert.equal(run(['package test\nimport input as request\np := request.limit'], { input }), bound('3'));
  assert.equal(run(['package test\nimport input.missing\np := missing'], { input }), '[]');
});

test('an imported name wins over a rule of its package, in its module only', () => {
  const modules = [
    'package test\nimport input.q\np := q',
    'package test\nq := 1\nr := q',
  ];
  const out = rego({ modules, query: 'x := [data.test.p, data.test.r]', input: '{"q":9}' });
  assert.equal(JSON.parse(out)[0].bindings.x.join(','), '9,1');
  const shadowed = ['package test\nimport data.other.q\nq := 1\np := q', 'package other\nq := 42'];
  assert.equal(run(shadowed), bound('42'));
});

test('a local of the imported name shadows the import', () => {
  const input = '{"x":7}';
  assert.equal(run(['package test\nimport input.x\np := y if { x := 1; y := x }'], { input }), bound('1'));
  assert.equal(run(['package test\nimport input.x\nf(x) := x\np := f(3)'], { input }), bound('3'));
  assert.equal(run(['package test\nimport input.x\np := x if { some x; x = 3 }'], { input }), bound('3'));
});

test('two document imports of one name shadow, whatever their documents', () => {
  const shadow = (first) => ['rego_compile_error', `import must not shadow ${first}`];
  fails(['package test\nimport data.a.b\nimport data.c.b\np := b'], ...shadow('import data.a.b'));
  fails(['package test\nimport input.b\nimport data.a.b\np := b'], ...shadow('import input.b'));
  fails(['package test\nimport data.a as x\nimport input.b as x\np := x'], ...shadow('import data.a as x'));
  fails(['package test\nimport data.a["b c"] as x\nimport input.y as x\np := x'], ...shadow('import data.a["b c"] as x'));
});

test('the no-op imports bind no name and combine freely', () => {
  const mod = 'package test\nimport rego.v1\nimport rego.v2\nimport future.keywords.in\n'
    + 'import future.keywords.and\nimport future.keywords\np := 1';
  assert.equal(run([mod]), bound('1'));
  assert.equal(run(['package test\nimport future.keywords.in\nimport data.other.in\np := 1']), bound('1'));
  assert.equal(run(['package test\nimport data.other.q\np := 1', 'package other\nq := 42']), bound('1'));
});

test('a path that is no import is a parse error', () => {
  const parse = (path) => [
    'rego_parse_error',
    `unexpected import path, must begin with one of: {data, future, input, rego}, got: ${path}`,
  ];
  fails(['package test\nimport rego.v3\np := 1'], ...parse('rego.v3'));
  fails(['package test\nimport future.keywords.bogus\np := 1'], ...parse('future.keywords.bogus'));
  fails(['package test\nimport future.foo\np := 1'], ...parse('future.foo'));
  fails(['package test\nimport data.a[x]\np := 1'], ...parse('data.a[x]'));
  fails(['package test\nimport data.a[1]\np := 1'], ...parse('data.a[1]'));
});

test('an import may name a root document, and then stands for it', () => {
  assert.equal(run(['package test\nimport input.obj as data\np := data.a'], { input: '{"obj":{"a":5}}' }), bound('5'));
  assert.equal(run(['package test\nimport input.obj as input\np := input.a'], { input: '{"obj":{"a":5}}' }), bound('5'));
  const modules = ['package test\nimport data.other as input\np := input.q', 'package other\nq := 42'];
  assert.equal(run(modules), bound('42'));
});
