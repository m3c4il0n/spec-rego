# L017-else

`else` chains on complete rules and functions: `p := 1 if { … } else := 2 if { … } else := 3`, and the
same on a function definition. Branches are tried in source order and the first that gives a value
answers, with every value it gives, so a branch giving two different values is the caller's conflict
error and later branches are never evaluated. A branch gives a value when its body holds and its head
term is defined under some answer of the body; `false` is a value and ends the chain, while a body that
never holds, a head that is undefined, or a builtin error in either (set aside, or reported first under
strict) passes to the next branch. A chain that answers nothing leaves the definition undefined, so a
`default` beside it answers instead. A function's else branches start from the environment its argument
patterns matched in, so they read the arguments by name, and a definition whose patterns do not match
gives nothing, else branches included.

The leaf registers the `else` rule kind, `values(rule, env, args, accepts)` (with `entries` attributing
each value to the definition, whose head location every branch shares), which functions reach through
`core/definitions.js`. Complete rules are computed by their own leaf, which reads a single else branch,
so a complete definition with a chain is rewritten after compilation: its head value becomes an `Else`
term holding the whole chain, main branch first, and the complete leaf collects its values under its
cache, demand trampoline and conflict error exactly as a plain head's.
