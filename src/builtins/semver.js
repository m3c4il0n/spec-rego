// L081-semver: semver.is_valid, semver.compare. Its row is in DESIGN.md "Leaves".
//
// Strict SemVer 2.0.0, as OPA's semver builtins read it (Masterminds/semver's StrictNewVersion): a core of
// three numbers with no leading zero, an optional prerelease of dot-separated identifiers (alphanumerics and
// hyphens, a numeric one with no leading zero), and optional build metadata of the same identifiers with
// leading zeros allowed. No leading "v", no partial version. semver.is_valid answers false for a non-string
// as for a bad string; semver.compare refuses a non-string as a type error and a bad string with OPA's
// `operand <pos>: string "<text>" is not a valid SemVer`.
//
// Comparison is SemVer precedence: core numbers numerically (exact, however long), a version with a
// prerelease before the same core without one, prerelease identifiers left to right (numeric numerically and
// below alphanumeric, alphanumeric in ASCII order, a shorter list below a longer one it prefixes), and build
// metadata ignored.

import { num } from '../core/number.js';
import { builtinError, operandOf } from '../core/operands.js';
import { defineBuiltin } from '../core/registry.js';
import { quote } from '../core/text.js';

const IDENT = /^[0-9A-Za-z-]+$/;
const NUMERIC = /^[0-9]+$/;

function corePart(text) {
  return NUMERIC.test(text) && (text === '0' || !text.startsWith('0'));
}

function identifiers(text, numericLeadingZero) {
  if (text === undefined) return [];
  const parts = text.split('.');
  for (const part of parts) {
    if (!IDENT.test(part)) return null;
    if (!numericLeadingZero && NUMERIC.test(part) && part.length > 1 && part.startsWith('0')) return null;
  }
  return parts;
}

// The parsed version {core: [major, minor, patch] as digit texts, pre: [identifier]}, or null when invalid.
function parse(text) {
  const plus = text.indexOf('+');
  const main = plus === -1 ? text : text.slice(0, plus);
  const build = plus === -1 ? undefined : text.slice(plus + 1);
  if (identifiers(build, true) === null) return null;
  const dash = main.indexOf('-');
  const core = dash === -1 ? main : main.slice(0, dash);
  const pre = dash === -1 ? undefined : main.slice(dash + 1);
  const parts = core.split('.');
  if (parts.length !== 3 || !parts.every(corePart)) return null;
  const preParts = identifiers(pre, false);
  if (preParts === null) return null;
  return { core: parts, pre: preParts, hasPre: pre !== undefined };
}

function compareNumeric(a, b) {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareIdent(a, b) {
  const aNum = NUMERIC.test(a);
  const bNum = NUMERIC.test(b);
  if (aNum && bNum) return compareNumeric(a, b);
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareParsed(a, b) {
  for (let i = 0; i < 3; i++) {
    const c = compareNumeric(a.core[i], b.core[i]);
    if (c !== 0) return c;
  }
  if (a.hasPre !== b.hasPre) return a.hasPre ? -1 : 1;
  const len = Math.min(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    const c = compareIdent(a.pre[i], b.pre[i]);
    if (c !== 0) return c;
  }
  if (a.pre.length === b.pre.length) return 0;
  return a.pre.length < b.pre.length ? -1 : 1;
}

function operandVersion(pos, value) {
  operandOf('semver.compare', pos, value, 'string');
  const parsed = parse(value);
  if (parsed === null) {
    throw builtinError('semver.compare', `operand ${pos}: string ${quote(value)} is not a valid SemVer`);
  }
  return parsed;
}

defineBuiltin('semver.is_valid', {
  fn: ([value]) => typeof value === 'string' && parse(value) !== null,
});
defineBuiltin('semver.compare', {
  fn: ([a, b]) => num(BigInt(compareParsed(operandVersion(1, a), operandVersion(2, b)))),
});
