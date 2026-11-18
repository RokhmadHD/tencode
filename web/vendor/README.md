# Vendored frontend libraries

No npm project, no CDN, no network at runtime. Files are copied verbatim from npm tarballs
(downloaded 2026-11, updated manually). Only the `//# sourceMappingURL` trailer line was removed
(no `.map` files are shipped).

| Package | Version | Tarball | Files |
|---|---|---|---|
| `@xterm/xterm` | 5.5.0 | https://registry.npmjs.org/@xterm/xterm/-/xterm-5.5.0.tgz (sha256 `bd954fa7…f59d2`) | `xterm/xterm.js` (`lib/xterm.js`, UMD, global `Terminal`), `xterm/xterm.css` (`css/xterm.css`) |
| `@xterm/addon-fit` | 0.10.0 | https://registry.npmjs.org/@xterm/addon-fit/-/addon-fit-0.10.0.tgz (sha256 `917ac449…b33`) | `xterm/addon-fit.js` (`lib/addon-fit.js`, UMD, global `FitAddon.FitAddon`) |

License: MIT (both). `xterm/LICENSE` holds the xterm.js license followed by the addon-fit license.

SHA-256 of the files as vendored here:

```
7a88e46a58847d3f17109e3d48cc8aa056a01997d00ceb76035f63370712d858  xterm/xterm.js
ba8e6985669488981ccf40c0cefe3aba80722cb6c92de7ad628b0bd717faf2b6  xterm/xterm.css
3e9ae6f6965ee1269d5574b905cf1bf559c2f44c784255b0034a71387e7719c9  xterm/addon-fit.js
81e951a4d4d7e361bd57f56d32d5ba5b8228d20c83e15fec2a3a744d29fc5da8  xterm/LICENSE
```

Not vendored: `@xterm/addon-web-links` (the project has no opener plugin, so links could not
be opened; skipped on purpose), webgl/canvas renderers (the default DOM renderer is used).

Update: download the new tarballs, copy the same files, strip the sourceMappingURL line, update
this table and the hashes, run `node --check` on both JS files.
