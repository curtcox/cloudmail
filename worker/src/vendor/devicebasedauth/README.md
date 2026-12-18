# Vendored @devicebasedauth/verify

An unmodified copy of `packages/verify/src/*.js` (tests left out) from
[device-based-auth](https://github.com/curtcox/device-based-auth) at commit `e0bb061`, until the package
is published to npm in a current version. It verifies devicebasedauth.org credentials, DPoP proofs,
connector tokens and status lists offline, and runs the OpenID Connect client used for sign-in.

The `.d.ts` files are ours (copied from SubEtha's vendored copy): types for the parts cloudmail
uses. The `.js` files must not be edited here; fix them upstream and copy them again:

```sh
V=../device-based-auth/packages/verify/src
for f in $(cd $V && ls *.js | grep -v '\.test\.js$'); do cp $V/$f worker/src/vendor/devicebasedauth/; done
(cd worker/src/vendor/devicebasedauth && shasum -a 256 *.js > SHA256SUMS)
```

then update the commit above. `shasum -a 256 -c SHA256SUMS` (in this directory) checks the copy,
and a test does the same.
