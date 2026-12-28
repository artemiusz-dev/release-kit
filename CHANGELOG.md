# Changelog

## 1.0.0 - 2026-12-28

- `release.cjs`: prepares a version, checks it in a pull request, tags it on the default branch and prints
  its release notes. Settings live in each repository's `release.json`.
- `action.yml`: the same checks, the tag and the GitHub release as one GitHub Actions step.
