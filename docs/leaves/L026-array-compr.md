# L026-array-compr — array comprehensions

`[term | body]` builds an array of the head term's value for every way the body holds, in evaluation order,
duplicates kept. A body that never holds, or a head term undefined under a body environment, contributes
nothing, so the value is always an array (`[]` at the least).

## Files

- `src/lang/array-compr.js` — the whole leaf: the `comprehension`/`array` syntax entry and the `ArrayCompr`
  node evaluator.
- `test/L026-array-compr.js` — end-to-end tests through `rego()`.

## Parsing

The collections leaf (L014) reads the first element and the `|`; this leaf's parse function receives
`(p, first, open)`, reads the body with `p.parseBody(']')`, and builds `{kind: 'ArrayCompr', text, term: first,
body}`. An empty body (`[x | ]`) is a parse error. A head term with an infix operator (`[x + 1 | …]`) is not a
comprehension, as in OPA: the collections leaf only hands over a first element that is a term of its own, so
`[a | b, c]` stays an array holding a set union.

## Evaluation and scope

The body runs under the environment the comprehension was reached in, so variables bound around it are captured.
For each environment the body yields, every value of the head term under it is appended. The result is yielded
paired with the original environment unchanged: nothing bound by the body or the head leaks out, and a variable
bound only later in the outer body is bound there independently (bodies run in source order until the safety
stage lands).

A local declared inside the body — by `:=` (including array/object patterns and a bare `input`/`data` in a
query), by `some`, or by `some … in` — shadows an outer variable of its name. The `locals` stage (L012) checks
a copy of the program and leaves names as written, so this evaluator does the shadowing: at the declaration,
the outer binding is dropped before the name is bound afresh. A reference before the declaration, and the
declaration's own right side, still see the outer variable. An assignment with `with` modifiers evaluates its
right side under the modifiers (unified with a carried variable) and then binds the same way.

The head term sees the body's locals. The `modules` stage resolves a head term without those locals in scope,
so a head reference to a declared name that is also a package rule or import alias arrives resolved to that
document (`x.a` as `data.pkg.x.a`); the evaluator reads such refs back onto the local variable, keeping the
segments the source wrote. The stage's ref checks refuse some of those resolved refs as undefined (or a
function used as a reference) where OPA raises nothing; a targeted stage-error review answers exactly those
refusals — every error must name a relocalized head ref, and no other ref in the program may spell the same
document.

## Uncertainties

- Safety and declaration checks are other leaves: an unsafe head variable (`[x | true]` with `x` unbound)
  yields `[]` here rather than OPA's compile error, and a variable referenced before its `:=` in the body
  captures the outer binding instead of being refused.
- `some`, `some … in`, `every`, `not` and `with` inside the body are evaluated by the core or their own leaves;
  only the shadowing of `some`/`some … in` declarations is handled here. An `every` variable shadowing an outer
  binding is that leaf's to handle, as it is outside a comprehension too.
