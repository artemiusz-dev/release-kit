# Changelog

## 1.2.0 - 2026-12-30

- Node 22 or newer: Node 20 is no longer supported upstream. The script itself is unchanged.
- Dependabot proposes updates of the pinned actions.

## 1.1.0 - 2026-12-29

- `plugin-checks.yml`, a workflow that plugin repositories call from their CI: plugin validation, gitleaks and
  the version check, with the tool versions pinned in one place.

## 1.0.1 - 2026-12-28

- Two pushes to the default branch close together no longer fail the release job when both carry the same version.
- The documented `npx` command works with npm 12, which refuses packages from git by default.

## 1.0.0 - 2026-12-28

- `release.cjs`: prepares a version, checks it in a pull request, tags it on the default branch and prints
  its release notes. Settings live in each repository's `release.json`.
- `action.yml`: the same checks, the tag and the GitHub release as one GitHub Actions step.
