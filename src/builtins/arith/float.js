// Go's math/big.Float at the precision OPA gives it (DESIGN.md "Values", L038-arith): a number read with
// new(big.Float).SetString has 64 mantissa bits, an operation on two such rounds to 64 bits, ties to even, and
// builtins.FloatToNumber prints Text('f', -1) for an integer value and Text('g', -1) otherwise: the shortest
// decimal that reads back as the same 64-bit float, in exponent form when its decimal exponent is below -4 or
// at least 6. A float here is {sign, mant, exp2}: sign * mant * 2^exp2, mant a 64-bit integer (0 for a zero,
// whose sign is kept, as Go keeps -0).

import { decimalOf } from '../../core/number.js';

const PREC = 64;
const TOP = 1n << 64n;

const bitLen = (x) => x.toString(2).length;

// The 64-bit float nearest sign * p/q * 2^shift (p, q positive), ties to even; sticky says the true value is
// a hair above p/q * 2^shift, so an exact tie rounds up.
function roundRational(sign, p, q, shift, sticky = false) {
  let e = BigInt(bitLen(p) - bitLen(q)) + shift; // value is in [2^(e-1), 2^(e+1))
  const d = e - shift;
  const below = d >= 0n ? p < q << d : p << -d < q;
  if (below) e -= 1n;
  const t = shift - e + BigInt(PREC - 1);
  const num = t >= 0n ? p << t : p;
  const den = t >= 0n ? q : q << -t;
  let mant = num / den;
  const twice = (num % den) * 2n;
  if (twice > den || (twice === den && (sticky || mant % 2n === 1n))) mant += 1n;
  if (mant === TOP) {
    mant >>= 1n;
    e += 1n;
  }
  return { sign, mant, exp2: e - BigInt(PREC - 1) };
}

// An approximation to sign * 10^t as {p, shift, sticky} with p at most 256 bits, for exponents too large to
// build 10^t exactly. The error is far below one 64-bit ulp.
function pow10Approx(t) {
  const neg = t < 0n;
  let exp = neg ? -t : t;
  let base = neg ? { p: (1n << 256n) / 10n, shift: -256n, sticky: true } : { p: 10n, shift: 0n, sticky: false };
  let out = { p: 1n, shift: 0n, sticky: false };
  const mul = (a, b) => {
    let p = a.p * b.p;
    let shift = a.shift + b.shift;
    let sticky = a.sticky || b.sticky;
    const drop = bitLen(p) - 256;
    if (drop > 0) {
      if ((p & ((1n << BigInt(drop)) - 1n)) !== 0n) sticky = true;
      p >>= BigInt(drop);
      shift += BigInt(drop);
    }
    return { p, shift, sticky };
  };
  while (exp > 0n) {
    if (exp % 2n === 1n) out = mul(out, base);
    exp >>= 1n;
    if (exp > 0n) base = mul(base, base);
  }
  return out;
}

/** The 64-bit float OPA reads the RegoNumber n as. */
export function floatOf(n) {
  const d = decimalOf(n);
  if (d.sign === 0) return { sign: n.text.startsWith('-') ? -1 : 1, mant: 0n, exp2: 0n };
  let digits = d.digits;
  let t = d.exp - BigInt(digits.length); // value = digits * 10^t
  let sticky = false;
  if (digits.length > 80) {
    sticky = /[1-9]/.test(digits.slice(80));
    t += BigInt(digits.length - 80);
    digits = digits.slice(0, 80);
  }
  const coeff = BigInt(digits);
  if (t >= -20000n && t <= 20000n) {
    const p = t >= 0n ? coeff * 10n ** t : coeff;
    const q = t >= 0n ? 1n : 10n ** -t;
    return roundRational(d.sign, p, q, 0n, sticky);
  }
  const f = pow10Approx(t);
  return roundRational(d.sign, coeff * f.p, 1n, f.shift, sticky || f.sticky);
}

function addFloats(a, b) {
  if (a.mant === 0n) return b.mant === 0n && a.sign !== b.sign ? { sign: 1, mant: 0n, exp2: 0n } : b;
  if (b.mant === 0n) return a;
  const diff = a.exp2 - b.exp2;
  if (a.sign === b.sign) {
    if (diff > 130n) return a;
    if (diff < -130n) return b;
    const shift = diff >= 0n ? b.exp2 : a.exp2;
    const p = (diff >= 0n ? a.mant << diff : a.mant) + (diff >= 0n ? b.mant : b.mant << -diff);
    return roundRational(a.sign, p, 1n, shift);
  }
  const mag = a.exp2 !== b.exp2 ? (a.exp2 > b.exp2 ? 1 : -1) : a.mant === b.mant ? 0 : a.mant > b.mant ? 1 : -1;
  if (mag === 0) return { sign: 1, mant: 0n, exp2: 0n };
  const [big, small] = mag > 0 ? [a, b] : [b, a];
  const gap = big.exp2 - small.exp2;
  if (gap > 130n) return big;
  return roundRational(big.sign, (big.mant << gap) - small.mant, 1n, small.exp2);
}

/** a op b as 64-bit floats, op one of 'plus', 'minus', 'mul', 'div' (the divisor is never zero). */
export function floatOp(op, a, b) {
  if (op === 'plus') return addFloats(a, b);
  if (op === 'minus') return addFloats(a, { sign: -b.sign, mant: b.mant, exp2: b.exp2 });
  const sign = a.sign * b.sign;
  if (a.mant === 0n) return { sign, mant: 0n, exp2: 0n };
  if (op === 'mul') return roundRational(sign, a.mant * b.mant, 1n, a.exp2 + b.exp2);
  return roundRational(sign, a.mant, b.mant, a.exp2 - b.exp2);
}

// Sign of c * 10^s - m * 2^b, for positive c and m.
function compareDecimalBinary(c, s, m, b) {
  let left = c;
  let right = m;
  if (s >= 0n) left *= 5n ** s;
  else right *= 5n ** -s;
  const d = s - b;
  if (d >= 0n) left <<= d;
  else right <<= -d;
  return left === right ? 0 : left < right ? -1 : 1;
}

// Whether cand * 10^s reads back as f: inside [f - ulp/2, f + ulp/2], the ends only when f's mantissa is even.
function readsBack(cand, s, f) {
  const inclusive = f.mant % 2n === 0n;
  const low = compareDecimalBinary(cand, s, f.mant * 2n - 1n, f.exp2 - 1n);
  const high = compareDecimalBinary(cand, s, f.mant * 2n + 1n, f.exp2 - 1n);
  return (low > 0 || (inclusive && low === 0)) && (high < 0 || (inclusive && high === 0));
}

// The shortest digits identifying f, and the decimal exponent of their first digit.
function shortest(f) {
  let e10 = Math.floor((Number(f.exp2) + PREC - 1) * Math.log10(2));
  if (Math.abs(e10) > 200000) {
    // An exponent no oracle case can print in full; the leading digits a double knows are enough here.
    const lead = Math.log10(Number(f.mant >> 11n)) + (Number(f.exp2) + 11) * Math.log10(2);
    e10 = Math.floor(lead);
    const digits = String(Math.round(10 ** (lead - e10 + 15))).replace(/0+$/, '');
    return { digits: digits || '1', e10 };
  }
  while (compareDecimalBinary(1n, BigInt(e10), f.mant, f.exp2) > 0) e10 -= 1;
  while (compareDecimalBinary(1n, BigInt(e10 + 1), f.mant, f.exp2) <= 0) e10 += 1;
  for (let n = 1; n <= 25; n += 1) {
    const s = BigInt(e10 - n + 1);
    let num = f.mant;
    let den = 1n;
    if (s >= 0n) den *= 5n ** s;
    else num *= 5n ** -s;
    const d = f.exp2 - s;
    if (d >= 0n) num <<= d;
    else den <<= -d;
    const floor = num / den;
    const down = readsBack(floor, s, f);
    const up = readsBack(floor + 1n, s, f);
    if (!down && !up) continue;
    const cand = up && (!down || (num % den) * 2n >= den) ? floor + 1n : floor;
    let digits = cand.toString();
    if (digits.length > n) {
      digits = '1';
      e10 += 1;
    }
    return { digits: digits.replace(/0+$/, '') || '0', e10 };
  }
  return { digits: '1', e10 }; // unreachable: 21 digits always identify a 64-bit float
}

const isInt = (f) => f.exp2 >= 0n || (f.exp2 >= -64n && f.mant % (1n << -f.exp2) === 0n);

/** FloatToNumber's text for f: 'f' form for an integer value, 'g' form otherwise, shortest digits. */
export function floatText(f) {
  if (f.mant === 0n) return f.sign < 0 ? '-0' : '0';
  const { digits, e10 } = shortest(f);
  const sign = f.sign < 0 ? '-' : '';
  if (isInt(f) && e10 <= 200000) return sign + digits.padEnd(Math.max(e10 + 1, digits.length), '0');
  if (e10 < -4 || e10 >= 6) {
    const frac = digits.length > 1 ? `.${digits.slice(1)}` : '';
    const exp = `${e10 < 0 ? '-' : '+'}${String(Math.abs(e10)).padStart(2, '0')}`;
    return `${sign}${digits[0]}${frac}e${exp}`;
  }
  if (e10 >= 0) return `${sign}${digits.slice(0, e10 + 1).padEnd(e10 + 1, '0')}.${digits.slice(e10 + 1)}`;
  return `${sign}0.${'0'.repeat(-e10 - 1)}${digits}`;
}
