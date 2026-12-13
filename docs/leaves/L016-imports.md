# L016-imports

Imports: `import data.…` and `import input.…`, with and without `as`, the no-op imports (`rego.v1`,
`future.keywords.*`), and their compile errors. `src/compiler/imports.js` exports `resolveImports(program)` and
registers it as the `imports` compile stage, which runs before `modules`.

The `modules` stage already resolves a `data` import's name to its ref, giving it precedence over a rule of the
same package, so this stage leaves those imports to it. An `input` import it does not resolve: here every mention
of the imported name in the module — in a rule head's segments, key and value, in bodies, calls, collections,
comprehensions and `with` targets — is rewritten to the `input.…` ref it stands for. A local of the same name (a
function argument, or a name declared by `:=`, `some`, `some … in` or `every`) shadows the import in its scope,
as in OPA. An import may even name a root document (`import input.obj as data`); mentions of `data` then stand
for `input.obj`.

Errors, in OPA's words:

- A path that is not a ground `data`/`input` ref, a `future.keywords.*` naming no keyword, or a `rego.*` naming
  no version is the parser's `unexpected import path, must begin with one of: {data, future, input, rego},
  got: …` (`rego_parse_error`), raised here because the parser leaf lets such paths through.
- Two document imports of one name in a module, whatever their documents or aliases, are
  `import must not shadow <the first import>` (`rego_compile_error`), the first import written as OPA writes it.

The no-op imports bind no name: they shadow nothing, are shadowed by nothing, and combine freely (`rego.v1` with
`rego.v2`, either with a `future.keywords.*`). An unused import is no error, and neither is one shadowing a rule
or a builtin — the imported name simply wins where it is mentioned, in its module only.
