# Review rules

## Important here

- A tag or release created for the wrong commit or version, or before the checks pass.
- A shipped change that gets through without a new version.
- A change that breaks callers pinned to the same major version: inputs, `release.json` keys, job names.
- An input or a branch name reaching a shell command unquoted.
- A permission wider than the job needs.

## Nits

Report at most five.

## Evidence

Each finding names the file and line and says what goes wrong.
