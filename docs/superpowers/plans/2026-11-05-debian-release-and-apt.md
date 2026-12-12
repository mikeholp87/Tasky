# Debian Releases and APT Repository Implementation Plan

> **For agentic workers:** Execute the plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Build validated Debian packages on version tags, publish GitHub Releases, and serve signed APT metadata from GitHub Pages.

**Architecture:** Keep Tauri as the package builder. Add a reusable package validator and a release workflow; use aptly to create signed static APT metadata and GitHub Pages to host it.

**Tech Stack:** Tauri 2 bundler, Debian dpkg tools, aptly, GPG, GitHub Actions, GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-11-05-debian-release-and-apt-design.md`

## Global Constraints

- Build on Ubuntu 22.04 to preserve the glibc 2.35 floor.
- Never store or commit the APT private signing key in the repository.
- Reject release tags that do not match the Tauri package version.
- Keep pull-request package validation independent from release credentials.
- Fail closed if package checks, signing, or deployment fails.
- Keep existing uncommitted work outside this feature untouched.

---

### Task 1: Add Debian package validation

**Files:** Create `scripts/validate-deb.sh`; add a package-validation workflow job in `.github/workflows/ci.yml`.

- [ ] Validate exactly one package path argument and require `dpkg-deb`, `desktop-file-validate`, and `dpkg-query`.
- [ ] Inspect control metadata and assert expected package name, architecture, runtime dependencies, executable, icon, and desktop entry.
- [ ] Install the package in an Ubuntu 22.04 job with dependencies, validate installed desktop metadata, then remove it.
- [ ] Run ShellCheck, shfmt, and the workflow job against a locally built package.

### Task 2: Automate GitHub Debian releases

**Files:** Create `.github/workflows/release-linux.yml`.

- [ ] Trigger on `v*` tags and grant only `contents: write` to the release job.
- [ ] Build on Ubuntu 22.04 using pinned existing action revisions and locked dependencies.
- [ ] Compare the tag version with `src-tauri/tauri.conf.json` and fail on mismatch.
- [ ] Run package validation, produce a SHA-256 checksum, and attach both files to a GitHub Release.
- [ ] Validate workflow syntax and exercise version/checksum steps locally.

### Task 3: Generate and sign APT repository metadata

**Files:** Extend `.github/workflows/release-linux.yml`; create `scripts/publish-apt.sh`.

- [ ] Import the release `.deb` into an aptly repository, publish the configured Debian distribution and architecture, and generate detached and inline signatures.
- [ ] Import the signing key only from a protected GitHub Actions environment secret; verify the configured fingerprint before signing.
- [ ] Publish atomically to a staging directory and fail if `Release.gpg` or `InRelease` verification fails.
- [ ] Test repository generation with a temporary local GPG key and install/verify through a temporary APT source.
- [ ] Run ShellCheck, shfmt, and workflow syntax validation.

### Task 4: Publish Pages and document installation

**Files:** Update `.github/workflows/release-linux.yml`, `README.md`, and `docs/PLATFORM_SUPPORT.md`.

- [ ] Deploy the signed static repository using GitHub Pages Actions with minimal `pages: write` and `id-token: write` permissions.
- [ ] Publish the public key and fingerprint; document one-time Pages, environment, secret, and tag-protection setup.
- [ ] Document keyring installation using `signed-by=`, supported architecture, APT source, install/update commands, and standalone `.deb` release downloads.
- [ ] Validate commands in a clean Ubuntu 22.04 environment and inspect the final workflow permissions and generated repository signatures.
