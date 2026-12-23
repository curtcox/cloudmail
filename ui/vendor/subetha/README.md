# Vendored SubEtha problem report client

An unmodified copy of `reports.js` from [SubEtha](https://github.com/curtcox/subetha)'s SDK v0.1.0
(MIT, [LICENSE](LICENSE)), built from commit `fda618b`: the same bytes as
https://subetha.us/sdk/v0.1.0/reports.js. The UI loads this copy, never that address. It has no
dependencies and makes no request until a person presses *Send report*.

`reports.d.ts` is ours: types for the parts the UI uses. `reports.js` must not be edited here; to
update it, copy a newer build, run `shasum -a 256 reports.js > SHA256SUMS`, and change the version
and commit above. `pnpm run check:boundaries` checks the hash.
