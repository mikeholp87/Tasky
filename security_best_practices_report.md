# Security Best Practices Report — Tasky (linux-port, v0.1.6)

Date: 2026-11-14

## Executive summary

Tasky is a Tauri 2 desktop app: a Rust backend (`src-tauri`, `tm-core`) and a React 19 + TypeScript + Vite frontend. The bundled skill references cover the frontend (React and general browser JS). No reference exists for Rust or Tauri, so I reviewed the backend against standard Tauri and Rust practice.

Overall the security posture is strong. **I found no critical, high or medium issues.** The WebView has least-privilege IPC (one capability, one window, an explicit command allowlist, no plugin permissions given to JS). The CSP is strict. Navigation is locked to bundled origins. Every disruptive action is confirmed in an OS dialog owned by the backend. Paths and PIDs never come from the UI without validation, and file writes are symlink-safe and atomic. CI pins actions to commit SHAs and audits npm and cargo dependencies.

I found two low-severity, defense-in-depth findings and two informational notes.

---

## Critical

None.

## High

None.

## Medium

None.

## Low

### SBP-1: Process names reach the native confirmation dialog without escaping

**Status: fixed in `459efd0`.** `control.rs` now uses `row.name.escape_debug()`.

- **Location:** `src-tauri/src/commands/control.rs:55-58`. To a lesser degree, `src-tauri/src/commands/services.rs:36-42`.
- **Evidence:**
  ```rust
  super::confirm::confirm(&app, &format!(
      "Apply {:?} to {} (PID {})?\nThis may stop work, ...\n{}",
      req.action, row.name, req.pid, assessment.reasons.join(" ")
  ))?;
  ```
  `row.name` comes from `sysinfo`'s `Process::name()` (`core/src/monitoring/processes.rs:88`). The process itself controls that value through `comm`/`PR_SET_NAME`, or through `argv[0]` for long names, and it can contain `\n` and other control characters.
- **Inconsistency:** The other prompts already defend against this. The volume label uses `escape_debug()` (`src/commands/volumes.rs:65`, with a test at `:89-90`), and the startup id does too (`src/commands/inspect.rs:51`).
- **Impact:** A hostile local process can name itself with embedded newlines, for example `"x\n\nThis is a safe, routine operation."`. That injects reassuring text into the "confirm operation" dialog, or pushes the real warning out of view. `confirm.rs:1-2` makes this dialog the trust boundary for consent, so its content should not be spoofable. Severity is low because the attacker must already run code as the same user.
- **Fix:** Escape `row.name` with `.escape_debug()`, matching `display_name` in `volumes.rs`. Add a test like `prompts_name_the_label_and_device`. In `services.rs`, `service.unit` passes `valid_unit` and `description` comes from single-line `systemctl` output. Escaping both is cheap insurance, but not required.

### SBP-2: The tag-release build job holds a write token and restores shared caches while running third-party build code

**Status: fixed (uncommitted).** `build` is now `contents: read` with no npm or cargo cache. A new `publish` job (`contents: write`) downloads the artifact, runs `sha256sum -c`, and uploads it to the release. The chain is now build → publish → apt → deploy. Item 3 (`--ignore-scripts`) was not adopted.

- **Location:** `.github/workflows/release-linux.yml:13-14` (`contents: write`), `:33` (`cache: npm`), `:38-40` (`Swatinem/rust-cache`), `:41` (`npm ci`, which runs install scripts), `:69` (release upload in the same job).
- **Impact:** The same job runs `npm ci` with lifecycle scripts, the full test suite, and `tauri build`, and it also has `contents: write`. It restores npm and cargo caches that other workflow runs on the default branch can write. A compromised dependency or a poisoned cache entry would execute in a job that can publish release assets. That job's `.deb` artifact is then signed into the APT repo. Mitigations already in place: `persist-credentials: false`, SHA-pinned actions, a separate `apt-signing` environment for the GPG key, and Pages deploy in its own job.
- **Fix (defense-in-depth):**
  1. Give `build` only `contents: read`. Move `softprops/action-gh-release` into a small `publish` job (`needs: build`, `contents: write`) that only downloads the `deb-release` artifact and uploads it.
  2. Disable the dependency caches in the release workflow: drop `cache: npm` and the `rust-cache` step. Release builds are rare, so the extra build time is cheap insurance.
  3. Optional: try `npm ci --ignore-scripts` in release and CI. Confirm that `@tauri-apps/cli` and `esbuild` still resolve their native binaries through optional dependencies before adopting it.

## Informational

### SBP-3: CSP allows `style-src 'unsafe-inline'`

- **Location:** `src-tauri/tauri.conf.json:26`
- **Notes:** `script-src 'self'` is strict, with no `unsafe-inline` and no `unsafe-eval`, and that directive is the one that matters for XSS. React inline `style={}` props and uPlot need inline styles, so this is an acceptable, documented-by-necessity trade-off. No change recommended.

### SBP-4: System tools are resolved through `PATH`

- **Location:** `core/src/platform/linux/volumes.rs` (`lsblk`, `udisksctl`) and `services.rs` (`systemctl`), via `tool.rs`.
- **Notes:** No shell is used, arguments are passed as separate argv entries, and `--` comes before unit names. The app runs with the user's own environment, so only a same-user attacker could plant a binary earlier in `PATH`, and that attacker gains nothing new. Absolute paths (`/usr/bin/...`) would be marginally stricter but would break on distros with different layouts. No change recommended.

---

## Verified strengths (no action needed)

- **IPC least privilege:** `capabilities/default.json` gives only the `main` window `main-commands`, plus event listen/unlisten. `opener`, `dialog` and `notification` grant no JS permissions; the backend calls them itself.
- **Navigation policy:** `src/security.rs` allows only `tauri://localhost` and `http(s)://tauri.localhost`, plus the dev server in debug builds. It has tests for lookalike hosts, `javascript:`, `data:` and `file:`.
- **CSP:** `object-src`, `frame-src`, `worker-src`, `base-uri` and `form-action` are all `'none'`. `connect-src` allows only IPC. Devtools are off. `withGlobalTauri` is not enabled.
- **Consent:** Backend-owned OS dialogs guard kill/suspend, service stop/restart, unmount/power-off, startup changes, autostart, benchmark runs and exports that include command lines (`commands/confirm.rs`). PID reuse is checked through `start_time` (`control.rs:46-49`).
- **Input validation:** PIDs (`validate.rs:9`), search paths (`validate.rs:18`), unit names (`valid_unit`), and startup ids (only plain file names; `../`, `/` and hidden names are rejected, with tests at `autostart.rs:361`). Volumes and benchmark targets are looked up from the backend's own list, never trusted from the request.
- **Filesystem safety:** Writes are atomic and private, and planted symlinks are refused (`filesystem::write_private_atomic`, with tests). Benchmark scratch directories must be owned by the user with mode `0700`, and scratch files use `create_new` (`benchmarks/disk/file.rs:159, 178-208`). Size-bounded reads (`read_text`/`read_text_prefix`) cover the pending diff.
- **Network:** The internet benchmark uses one fixed HTTPS host (`speed.cloudflare.com`), rustls, `max_redirects(0)` and transfer caps of 1 GiB per request (`provider.rs:89-140`).
- **Notifications:** Pango markup is escaped on Linux (`desktop.rs:364`).
- **Frontend:** No `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `window.open`, `postMessage` or dynamic script loading anywhere in `src/`. `localStorage` holds only UI preferences, and every value is checked against an allowlist on load (`processStore.ts:118`, `uiStore.ts:45`). `import.meta.env` is used only for `DEV` gates.
- **Supply chain:** Actions are pinned to SHAs, top-level permissions are `contents: read`, `npm ci` uses the lockfile, `cargo --locked` is used, the scheduled `security.yml` runs `npm audit --package-lock-only`, `cargo audit` and `cargo deny`, and the signing key sits in a gated environment and is deleted after use.
