# release-kit

One release scheme for every repository. A pull request that changes the product carries its own version;
when it reaches `main`, CI tags it `vX.Y.Z` and publishes a GitHub release. Nobody runs anything after the merge.

## Rules

- One pull request that changes shipped files = one version = one tag. A direct commit to `main` follows the
  same rule: the version goes into that commit.
- Changes to docs, tests or CI only keep the version and get no tag.
- SemVer: patch for fixes, minor for new features, major for breaking changes.
- Every version has a `## X.Y.Z - YYYY-MM-DD` section in `CHANGELOG.md`; it becomes the release notes.
- Only CI creates tags, after the other checks pass.

## Add it to a repository

1. `release.json` in the root:

   ```json
   {
     "name": "my-project",
     "versionFiles": ["package.json", "package-lock.json"],
     "shipped": ["src/**", "package.json"],
     "notShipped": ["**/*.test.ts"]
   }
   ```

   `versionFiles` are JSON files that must all carry the same version. Patterns are paths from the root;
   `*` stays inside one folder and `**` crosses folders, other wildcards are refused.

2. `CHANGELOG.md` with a section for the current version.

3. Two jobs in the CI workflow, which runs on `pull_request` and on `push` to `main`:

   ```yaml
   version:
     if: github.event_name == 'pull_request'
     runs-on: ubuntu-24.04
     steps:
       - uses: actions/checkout@v7
         with:
           fetch-depth: 0
       - uses: artemiusz-dev/release-kit@v1.2.0

   release:
     if: github.event_name == 'push' && github.ref == 'refs/heads/main'
     needs: [test]
     runs-on: ubuntu-24.04
     permissions:
       contents: write
     steps:
       - uses: actions/checkout@v7
         with:
           fetch-depth: 0
       - uses: artemiusz-dev/release-kit@v1.2.0
   ```

### Claude Code plugins

A plugin repository gets its usual checks from one shared workflow, `plugin-checks.yml`:
`claude plugin validate --strict`, gitleaks over the full history, and the version check from step 3. Its own
CI keeps only the tests and the release job:

```yaml
jobs:
  test:
    # the repository's own tests

  checks:
    uses: artemiusz-dev/release-kit/.github/workflows/plugin-checks.yml@v1.2.0

  release:
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    needs: [test, checks]
    # the rest as in step 3
```

The versions of Claude Code and gitleaks are pinned in that workflow, so an update is one change here. Set
`with: { plugin: false }` for a repository that is not a plugin.

Good to know:

- Leave `persist-credentials` on in the release job's checkout: the tag is pushed with those credentials.
- GitHub starts no workflow for a tag or a release made with the job's own token. A deploy that should follow
  a release belongs in the same workflow, after the `release` job.

## Release a change

In the branch, before the pull request (or before a direct commit to `main`):

```bash
npx --yes --allow-git=root github:artemiusz-dev/release-kit#v1.2.0 --prepare minor
```

This writes the version and adds the CHANGELOG heading. Describe the change under it and commit everything
together. `--help` lists the other commands. npm 12 refuses packages from git without `--allow-git=root`.

Stacked pull requests are checked against their own base, so each one bumps over the one below it. If two
pull requests took the same version, the second one bumps again after the first is merged. Versions that reach
`main` in one push get one tag, the newest; its release notes include the sections of the others.
