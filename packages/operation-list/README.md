# Operation list

A standalone OpenAPI request generator for cloudmail and todospace. It takes an
operation's method, path and input schema. Path parameters follow template order.
GET and DELETE put the remaining fields in the query. Other methods use a JSON
body when fields remain. The generator preserves the input schema's other keywords.

Call `openApiRequest(operation, options)` and spread the result into an OpenAPI
operation. Pass `extraParameters` for service-owned headers and query flags.
With `requireBody: true`, any emitted body is required as it is in cloudmail.
The default requires a body only when it contains a required field, as in todospace.
Each app controls operation selection, access rules, responses and the rest of
its OpenAPI document.

## Verification

From the cloudmail repository, with a todospace checkout alongside it:

```sh
TODOSPACE_DIR="$(cd ../todospace && pwd)" pnpm --filter @cloudmail/operation-list test
```

The tests compare the generated parameters and request bodies for every operation
with each app's existing output. The default workspace test run checks cloudmail.

Build an installable ESM package with declarations using
`pnpm --filter @cloudmail/operation-list pack`. The package has zero runtime
dependencies. Both apps currently use their own generators.
