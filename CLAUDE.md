# release-kit

One release scheme for every repository: `release.cjs`, the action in `action.yml` and the shared
`plugin-checks.yml` workflow.

- `npm test` must pass.
- Other repositories run this code from a tag, so a change in behaviour reaches them only when they move the pin.
- Node standard library only.
- A CI job or matrix version that is renamed, in `ci.yml` or `plugin-checks.yml`, also needs the rulesets on `main`
  updated in this repository and in every caller, or pull requests wait for a check that never arrives.
