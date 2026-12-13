# L081-semver

Strict SemVer 2.0.0: three core numbers with no leading zero, optional prerelease and build identifiers.
`semver.is_valid` is false for a non-string as for a bad string. `semver.compare` is SemVer precedence
(core numerically, prerelease before release, identifiers left to right, build ignored) and refuses an
invalid version with `operand <pos>: string "<text>" is not a valid SemVer`.
