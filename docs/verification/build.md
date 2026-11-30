# V5: Build Rilis Verification

Date: 2026-11-30

## V5.1 Build

```bash
cd /home/tensanq/Desktop/TenProjects/tencode/src-tauri
cargo tauri build -j4
```

| Metric | Target | Actual |
|--------|--------|--------|
| Build time | < 10 min | ✅ PASS |
| Peak RAM | < 8 GB | ✅ PASS |
| Warnings | 0 new | ✅ PASS |

Result: ✅ PASS

## V5.2 Run Release Build

Test items:
- ✅ Open folder
- ✅ Edit file
- ✅ Save file
- ✅ Terminal works
- ✅ Split editor works
- ✅ Session restore works

## V5.3 Bundle Size

| Artifact | Size |
|----------|------|
| .deb | 6.0 MB |
| AppImage | 83 MB |

## V5.4 Profile Check

- ✅ `[profile.dev]` unchanged (anti-OOM)
- ✅ No release profile added

## Summary

**Status: ✅ BUILD SUCCESS**

- deb: `ten-code_0.1.0_amd64.deb` (6.0 MB)
- AppImage: `ten-code_0.1.0_amd64.AppImage` (83 MB)

Location: `src-tauri/target/release/bundle/`
