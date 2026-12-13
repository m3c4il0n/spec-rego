// L038-arith: arithmetic (DESIGN.md "Leaves"). Exact integers, the 64-bit float path and its shortest
// text, division and remainder errors, set difference, and operand type errors.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const value = (query, extra = {}) => {
  const rows = JSON.parse(rego({ query: `x := ${query}`, ...extra }));
  return rows[0].bindings.x;
};
const text = (query, extra = {}) => rego({ query: `x := ${query}`, ...extra })
  .match(/"x":([^,}]+)/)[1];
const error = (query, extra = {}) => {
  try {
    rego({ query: `x := ${query}`, strict: true, ...extra });
  } catch (err) {
    return `${err.code}: ${err.message}`;
  }
  return 'no error';
};

test('integers are exact, however large, in any spelling', () => {
  assert.equal(value('49649733057 + 1'), 49649733058);
  assert.equal(text('18446744073709551617 + 1'), '18446744073709551618');
  assert.equal(text('18446744073709551617 * 2'), '36893488147419103234');
  assert.equal(text('123456789012345678901234567890 + 1'), '123456789012345678901234567891');
  assert.equal(text('1e30 + 1'), '1000000000000000000000000000001');
  assert.equal(text('1e100 * 1e100'), `1${'0'.repeat(200)}`);
  assert.equal(text('10.00 + 5'), '15');
  assert.equal(value('-5'), -5);
  assert.equal(value('2 - 5'), -3);
});

test('the float path rounds to 64 mantissa bits and prints the shortest text', () => {
  assert.equal(text('0.1 + 0.2'), '0.3');
  assert.equal(text('1 / 3'), '0.33333333333333333334');
  assert.equal(text('2 / 3'), '0.6666666666666666667');
  assert.equal(text('10 / 3'), '3.3333333333333333333');
  assert.equal(text('2 / 4'), '0.5');
  assert.equal(text('1.5 + 2.5'), '4');
  assert.equal(text('1.1 - 1'), '0.10000000000000000002');
  assert.equal(text('1234567.8 + 0'), '1.2345678e+06');
  assert.equal(text('123456.7 + 0'), '123456.7');
  assert.equal(text('0.00001 + 0'), '1e-05');
  assert.equal(text('0.0001 + 0'), '0.0001');
  assert.equal(text('1e20 + 0.5'), '100000000000000000000');
});

test('division is exact on integers only when the divisor divides the dividend', () => {
  assert.equal(text('6 / 3'), '2');
  assert.equal(text('-6 / 3'), '-2');
  assert.equal(text('1 / 4'), '0.25');
  assert.equal(text('0 / 5'), '0');
  assert.equal(text('0 / -5'), '-0');
  assert.equal(text('1e109 / 1e100'), '1000000000');
  assert.equal(error('1 / 0'), 'eval_builtin_error: div: divide by zero');
  assert.equal(error('1 / 0.0'), 'eval_builtin_error: div: divide by zero');
  assert.equal(rego({ query: 'x := 1 / 0' }), '[]');
});

test('remainder takes the dividend sign and refuses floating-point operands', () => {
  assert.equal(value('7 % 4'), 3);
  assert.equal(value('-17 % 5'), -2);
  assert.equal(value('17 % -5'), 2);
  assert.equal(value('4.0 % 3'), 1);
  assert.equal(text('18446744073709551617 % 18446744073709551616'), '1');
  assert.equal(error('7 % 0'), 'eval_builtin_error: rem: modulo by zero');
  assert.equal(error('1.1 % 1'), 'eval_builtin_error: rem: modulo on floating-point number');
  assert.equal(error('7 % 0.5'), 'eval_builtin_error: rem: modulo on floating-point number');
});

test('minus on sets is set difference', () => {
  assert.deepEqual(value('{1, 2, 3, 4} - {1, 3}'), [2, 4]);
  assert.deepEqual(value('{1, 2} - set()'), [1, 2]);
  assert.deepEqual(value('set() - {1}'), []);
  assert.deepEqual(value('{"a", 1} - {1.0}'), ['a']);
});

test('operand type errors name the operand and the type it must be', () => {
  const input = { input: '{"s":"x","n":1}' };
  assert.equal(error('input.s + 1', input), 'eval_type_error: plus: operand 1 must be number but got string');
  assert.equal(error('1 + input.s', input), 'eval_type_error: plus: operand 2 must be number but got string');
  assert.equal(error('{1} - 1'), 'eval_type_error: minus: operand 2 must be set but got number');
  assert.equal(error('1 - {1}'), 'eval_type_error: minus: operand 2 must be number but got set');
  assert.equal(
    error('input.s - 1', input),
    'eval_type_error: minus: operand 1 must be one of {number, set} but got string',
  );
  assert.equal(error('input.s * 2', input), 'eval_type_error: mul: operand 1 must be number but got string');
  assert.equal(error('input.s / 2', input), 'eval_type_error: div: operand 1 must be number but got string');
  assert.equal(error('input.s % 2', input), 'eval_type_error: rem: operand 1 must be number but got string');
});
