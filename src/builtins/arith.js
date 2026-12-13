// L038-arith: `+ - * / %` and unary minus (minus(0, x)), and set difference. Its row is in DESIGN.md
// "Leaves"; the behaviour is OPA v1.23.0's topdown/arithmetic.go, which does each operation in the narrowest
// representation that holds both operands exactly: an integer operation on two integer-valued numbers is exact
// over arbitrary-precision integers (1e30 + 1, 18446744073709551617 * 2), division of integers is exact only
// when the divisor divides the dividend, and everything else goes through a 64-bit-mantissa big.Float
// (arith/float.js), whose shortest decimal text is the result's text: 0.1 + 0.2 is 0.3, 1 / 3 is
// 0.33333333333333333333, 1234567.8 + 0 is 1.2345678e+06, and 0 / -5 is -0. `%` is the remainder, taking the
// dividend's sign, and refuses a floating-point operand. `-` on two sets is their difference.
//
// L005-eval answers these five names inside the evaluator (eval/eval/builtins.js SIMPLE_BUILTINS) as a stopgap
// until this leaf lands, and that stopgap leaves set difference undefined and words rem's errors its own way.
// Registering the table entries alone would never be reached, so this module also retires the five names from
// SIMPLE_BUILTINS, as L015-compare does: from then on the evaluator's builtin-table path calls the functions
// below, with the output argument and strict builtin errors handled there.

import { SIMPLE_BUILTINS } from '../eval/eval/builtins.js';
import { decimalOf, num } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { isSet, setOf } from '../core/value.js';
import { floatOf, floatOp, floatText } from './arith/float.js';

for (const name of ['plus', 'minus', 'mul', 'div', 'rem']) SIMPLE_BUILTINS.delete(name);

// The exact integer a number is, or null when it is not integer-valued, or is an integer of more than
// maxDigits digits (where the float path's shortest text stands in, as core/number.js's toBigInt bounds it).
function integerOf(n, maxDigits = 100000n) {
  const d = decimalOf(n);
  if (d.sign === 0) return 0n;
  if (BigInt(d.digits.length) > d.exp || d.exp > maxDigits) return null;
  return BigInt(d.sign) * BigInt(d.digits) * 10n ** (d.exp - BigInt(d.digits.length));
}

const INT_OPS = {
  plus: (x, y) => x + y,
  minus: (x, y) => x - y,
  mul: (x, y) => x * y,
};

// a op b for RegoNumbers a and b, op one of plus, minus, mul, div. Division by zero is div's builtin error.
function numeric(op, a, b) {
  const x = integerOf(a);
  const y = integerOf(b);
  if (op === 'div') {
    if (decimalOf(b).sign === 0) throw builtinError('div', 'divide by zero');
    if (x !== null && y !== null && x % y === 0n) {
      if (x !== 0n) return num(x / y);
      return num(a.text.startsWith('-') !== b.text.startsWith('-') ? '-0' : '0');
    }
  } else if (x !== null && y !== null) {
    return num(INT_OPS[op](x, y));
  }
  return num(floatText(floatOp(op, floatOf(a), floatOf(b))));
}

function remainder(a, b) {
  const fractional = (n) => {
    const d = decimalOf(n);
    return d.sign !== 0 && BigInt(d.digits.length) > d.exp;
  };
  if (fractional(a) || fractional(b)) throw builtinError('rem', 'modulo on floating-point number');
  if (decimalOf(b).sign === 0) throw builtinError('rem', 'modulo by zero');
  const x = integerOf(a, 2000000n);
  const y = integerOf(b, 2000000n);
  if (x !== null && y !== null) return num(x % y);
  // An integer of more than two million digits: the remainder is the dividend when it is the smaller, and
  // otherwise a value no case can print in full either way, so the float text stands in.
  const smaller = decimalOf(a).exp < decimalOf(b).exp
    || (decimalOf(a).exp === decimalOf(b).exp && decimalOf(a).digits < decimalOf(b).digits.padEnd(decimalOf(a).digits.length, '0'));
  return num(smaller ? floatText(floatOf(a)) : '0');
}

const binary = (name, op) => ([a, b]) => numeric(op, operandOf(name, 1, a, 'number'), operandOf(name, 2, b, 'number'));

defineBuiltin('plus', { fn: binary('plus', 'plus') });
defineBuiltin('mul', { fn: binary('mul', 'mul') });
defineBuiltin('div', { fn: binary('div', 'div') });
defineBuiltin('rem', {
  fn: ([a, b]) => remainder(operandOf('rem', 1, a, 'number'), operandOf('rem', 2, b, 'number')),
});
defineBuiltin('minus', {
  fn: ([a, b]) => {
    if (isSet(a)) {
      const other = operandOf('minus', 2, b, 'set');
      return setOf(a.values().filter((v) => !other.has(v)));
    }
    operandOf('minus', 1, a, 'number', 'set');
    return numeric('minus', a, operandOf('minus', 2, b, 'number'));
  },
});

/** The RegoNumber a + b. */
export function add(a, b) {
  return numeric('plus', a, b);
}

/** The RegoNumber a - b (numbers only; set difference is the minus builtin's). */
export function subtract(a, b) {
  return numeric('minus', a, b);
}

/** The RegoNumber a * b. */
export function multiply(a, b) {
  return numeric('mul', a, b);
}

/** The RegoNumber a / b; throws div's divide-by-zero error. */
export function divide(a, b) {
  return numeric('div', a, b);
}
