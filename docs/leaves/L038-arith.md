# L038-arith

`plus`, `minus`, `mul`, `div`, `rem` (so `+ - * / %` and unary minus, which is `minus(0, x)`), in
`src/builtins/arith.js` with the float model in `src/builtins/arith/float.js`. Exports `add`, `subtract`,
`multiply`, `divide` over `RegoNumber`s for later leaves; `divide` throws div's divide-by-zero error.

OPA v1.23.0 does arithmetic in the narrowest representation that holds both operands exactly
(`topdown/arithmetic.go`), and so does this leaf:

- Two integer-valued operands (any spelling: `4.0`, `1e30`) under `+`, `-`, `*` are exact
  arbitrary-precision integers, as is `%`, whose result takes the dividend's sign. Division of integers is
  exact only when the divisor divides the dividend (`6 / 3` is `2`, `1e109 / 1e100` is `1000000000`), with
  `-0` kept when a zero dividend or divisor is negative (`0 / -5` is `-0`).
- Everything else goes through Go's `math/big.Float` as OPA reads a number into it: 64 mantissa bits,
  round-to-nearest-even on reading and on the operation. The result's text is `FloatToNumber`'s: the
  shortest decimal that reads back as the same float, in `f` form for an integer value and `g` form
  otherwise (exponent form below `1e-4` and from `1e6` up, for a non-integer). So `0.1 + 0.2` is `0.3`,
  `1 / 3` is `0.33333333333333333334`, `1234567.8 + 0` is `1.2345678e+06`, and a large integer mixed with a
  fraction loses its low bits (`18446744073709551617 + 0.5` is `18446744073709551616`).
- Errors are OPA's: `div: divide by zero`, `rem: modulo by zero`, `rem: modulo on floating-point number`
  (a fractional operand, checked before a zero divisor), and operand type errors from `core/operands.js`.
  `minus` on a set needs a set second operand, on a number a number, and on anything else reports
  `minus: operand 1 must be one of {number, set} but got <type>`.
- `minus` on two sets is set difference, keeping the left set's elements as written.

The five names are retired from L005-eval's `SIMPLE_BUILTINS` stopgap, as L015-compare does, so the
evaluator's builtin-table path (output argument, strict errors) reaches these functions.
