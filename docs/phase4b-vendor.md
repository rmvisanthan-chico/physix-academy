# Vendored dependency record — @supabase/supabase-js

| Item              | Value                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------- |
| Package           | `@supabase/supabase-js`                                                                                     |
| Version           | **2.120.1** — pinned; upgrades are deliberate commits (blueprint D6)                                        |
| License           | MIT — `LICENSE` vendored beside the build                                                                   |
| Source            | npm registry tarball for 2.120.1; the vendored file is the package's `dist/umd/supabase.js`, byte-identical |
| Vendored as       | `js/vendor/supabase/supabase.js` (223,362 bytes)                                                            |
| SHA-256 (build)   | `cd6b2c20154d569a06b18f3e73493db0e2d59b2ae44dd8317a046a8613ca5246`                                          |
| SHA-256 (LICENSE) | `334dd6820e2eaeab2064e7c59001b810566728a28a41a7c1dbf69bbee17d0936`                                          |
| ESM entry         | `js/vendor/supabase/supabase-js.mjs` — project-authored wrapper, NOT an upstream file                       |
| Date vendored     | 2026-12-18, under the owner delegation (D6 approved-in-delegation, recorded in `docs/phase4b-decisions.md`) |

## Why UMD and not the package's ESM entry

The upstream ESM entry (`dist/index.mjs`) imports five sibling packages
(`@supabase/auth-js`, `functions-js`, `postgrest-js`, `realtime-js`,
`storage-js`) by bare specifier. A static site with no build step cannot
resolve bare specifiers, and the blueprint forbids new CDN script origins.
The official single-file browser build is the UMD bundle: it is vendored
byte-identical, and the wrapper injects it as a same-origin classic script
(CSP `script-src 'self'`), re-exporting the global as ESM.

This deviates from blueprint 19.2's "browser ESM build" wording. The
deviation is recorded here and in the decision log; every security property
the blueprint required is met: pinned official bytes, license vendored,
hashes recorded, no CDN origin, lazy loading behind the flag.

## Verify the vendored build

```powershell
Get-FileHash js\vendor\supabase\supabase.js -Algorithm SHA256
# expect: cd6b2c20154d569a06b18f3e73493db0e2d59b2ae44dd8317a046a8613ca5246
Get-FileHash js\vendor\supabase\LICENSE -Algorithm SHA256
# expect: 334dd6820e2eaeab2064e7c59001b810566728a28a41a7c1dbf69bbee17d0936
```

## Dark-build status

Nothing imports this directory while `js/cloud-config.js` has
`enabled: false`. The bundle is fetched lazily (script injection inside the
wrapper) only after the flag is opened. It is not part of the initial
payload, so the audit-perf bundle budget is unaffected until — and unless —
it is ever loaded eagerly, which the design forbids (blueprint 19.6).
