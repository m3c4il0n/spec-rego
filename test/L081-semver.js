// L081-semver: strict SemVer validity and precedence.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query) => rego({ query });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('validity is strict', () => {
  for (const [text, value] of [
    ['"1.2.3"', 'true'], ['"0.0.0"', 'true'], ['"1.2.3-0a"', 'true'], ['"1.2.3+01"', 'true'],
    ['"1"', 'false'], ['"v1.2.3"', 'false'], ['"01.2.3"', 'false'], ['"1.2.3-01"', 'false'],
    ['"1.2.3-"', 'false'], ['"1.2.3+"', 'false'], ['1', 'false'],
  ]) {
    const query = `x := semver.is_valid(${text})`;
    assert.equal(run(query), bound(query, value), query);
  }
});

test('precedence, prerelease before release, build ignored', () => {
  const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2',
    '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 0; i + 1 < chain.length; i++) {
    const query = `x := semver.compare("${chain[i]}", "${chain[i + 1]}")`;
    assert.equal(run(query), bound(query, '-1'), query);
  }
  const query = 'x := semver.compare("1.2.3+01", "1.2.3+2")';
  assert.equal(run(query), bound(query, '0'));
});

test('an invalid version is the builtin error, naming the operand', () => {
  assert.throws(
    () => run('x := semver.compare("1.02.3", "1.2.3")'),
    (err) => err.code === 'eval_builtin_error'
      && err.message === 'semver.compare: operand 1: string "1.02.3" is not a valid SemVer',
  );
});
