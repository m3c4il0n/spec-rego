// L026-array-compr: array comprehensions `[t | body]`. Expected outcomes are OPA v1.23.0's.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const input = '{"a":[1,2,3,4],"o":{"x":1,"y":2}}';
const run = (query, extra = {}) => rego({ query, input, ...extra });
const bound = (query, name = 'xs', extra = {}) => JSON.parse(run(query, extra))[0].bindings[name];
const value = (modules, query = 'data.t.p') => JSON.parse(rego({ modules, query }))[0].expressions[0].value;

test('the head term for every way the body holds, in order, duplicates kept', () => {
  assert.deepEqual(bound('xs := [x | x := input.a[_]]'), [1, 2, 3, 4]);
  assert.deepEqual(bound('xs := [x | x := [3, 1, 3, 1][_]]'), [3, 1, 3, 1]);
  assert.deepEqual(bound('xs := [[k, v] | v := input.o[k]]'), [['x', 1], ['y', 2]]);
  assert.deepEqual(bound('xs := [false | true]'), [false]);
  assert.deepEqual(bound('xs := [x | x = input.a[_]; x > 2]'), [3, 4]);
});

test('an undefined body or head term contributes nothing', () => {
  assert.deepEqual(bound('xs := [1 | input.zzz]'), []);
  assert.deepEqual(bound('xs := [input.zzz | true]'), []);
  assert.deepEqual(bound('xs := [x | x := 1; x == 2]'), []);
  assert.deepEqual(bound('xs := [y | x := [0, 1, 2][_]; y := [10, 20][x]]'), [10, 20]);
  assert.deepEqual(bound('xs := [x | x := input.zzz]'), []);
});

test('a variable bound around the comprehension is captured', () => {
  assert.deepEqual(bound('max := 2; xs := [x | x := input.a[_]; x > max]'), [3, 4]);
  assert.deepEqual(bound('y := 2; xs := [y | y = input.a[_]]'), [2]);
  assert.deepEqual(bound('xs := [x | x = [1, 2][_]]; x := 9', 'x'), 9);
});

test('nothing bound inside leaks out', () => {
  assert.equal(
    run('xs := [x | x := input.a[_]]'),
    '[{"bindings":{"xs":[1,2,3,4]},"expressions":[{"text":"xs := [x | x := input.a[_]]","value":true}]}]',
  );
  assert.deepEqual(bound('i := 0; xs := [input.a[i] | true]; y := i', 'y'), 0);
});

test('a local declared inside shadows the outer variable, which stands after', () => {
  assert.deepEqual(bound('x := 99; xs := [x | x := input.a[_]]'), [1, 2, 3, 4]);
  assert.deepEqual(bound('x := 1; xs := [x | x := 2]; y := x', 'y'), 1);
  assert.deepEqual(bound('x := 10; xs := [x | x := x + 1]'), [11]);
  assert.deepEqual(bound('a := 0; b := 0; xs := [[a, b] | [a, b] := [1, 2]]'), [[1, 2]]);
  assert.deepEqual(bound('a := 0; xs := [a | {"k": a} := {"k": 5}]'), [5]);
  assert.deepEqual(bound('x := 1; xs := [x | some x; x = 2]'), [2]);
  assert.deepEqual(bound('x := 99; xs := [x | some x in [1, 2]]'), [1, 2]);
  assert.deepEqual(bound('x := 1; xs := [x | x := input.a with input as {"a": 2}]'), [2]);
});

test('nested comprehensions, and a comprehension anywhere a term stands', () => {
  assert.deepEqual(bound('xs := [[y | y := x[_]] | x := [[1, 2], [3]][_]]'), [[1, 2], [3]]);
  assert.deepEqual(bound('x := 0; xs := [[x | x := [1, 2][_]] | x := 5]'), [[1, 2]]);
  assert.deepEqual(bound('n := count([x | x := input.a[_]])', 'n'), 4);
  assert.deepEqual(bound('y := [x | x := [10, 20][_]][1]', 'y'), 20);
  assert.deepEqual(bound('o := {"a": [x | x := [1, 2][_]]}', 'o'), { a: [1, 2] });
  assert.deepEqual(bound('[a, b] = [x | x := [1, 2][_]]', 'b'), 2);
});

test('in a rule, and a declared local shadows a rule of its name in the head', () => {
  assert.deepEqual(value(['package t\np := [x | x := [1, 2][_]]']), [1, 2]);
  assert.deepEqual(value(['package t\nx := 99\np := [x | x := 1]']), [1]);
  assert.deepEqual(value(['package t\nx := 99\np := [x[0] | x := [7, 8]]']), [7]);
  assert.deepEqual(value(['package t\nx := 99\np := [x.a | x := {"a": 1}]']), [1]);
  assert.deepEqual(value(['package t\nx(a) := a\np := [x | x := 1]']), [1]);
  assert.deepEqual(value(['package t\nx := 99\np := [data.t.x | x := 1]']), [99]);
});

test('a query comprehension may declare a root document', () => {
  assert.deepEqual(bound('xs := [input | input := 5]'), [5]);
  assert.deepEqual(bound('xs := [data.t | data := {"t": 5}]'), [5]);
});

test('what is not a comprehension', () => {
  const parseError = (query) => assert.throws(() => run(query), (err) => err.code === 'rego_parse_error', query);
  parseError('xs := [1 | ]');
  parseError('xs := [x | x := 1;]');
  parseError('xs := [x + 1 | x := 1]');
  parseError('xs := [| true]');
});
