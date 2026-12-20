# Doscientos GitHub Actions

## npm-auto-release

Composite action for package repositories using npm Trusted Publishing. It runs
the package-owned `release:check` script, bumps patch versions when the pushed
commit did not change `package.json`, preserves manual minor/major changes,
creates an annotated tag and publishes with provenance.

The caller must check out the repository and retain a local `publish.yml` with
`contents: write`, `id-token: write`, its GitHub environment and the trusted
publisher configuration. This is required because npm validates the caller's
workflow, not this composite action.

Use a protected `main` branch and pin consumers to an immutable action commit
SHA. The `v1` tag is only a convenience pointer for initial adoption.

### Coordinated workspaces

`npm-auto-release/workspace` prepares and publishes two packages with one
version, in dependency order. Install `@doscientos/changelog@0.1.4` as a root
dev dependency, keep a `## Unreleased` section and baseline version in each
package changelog, and pass two `packages/...` directories (core first).

The caller must use a full-history checkout and two jobs in the same workflow:
`prepare` on pushes to `main` with `contents: write` and `actions: write`, and
`publish` on `workflow_dispatch` with `id-token: write` in its npm environment.
Forward the optional `expected_sha` input as `expected-sha`. The action checks
the registry and `main`, validates and packs both packages, atomically commits
and tags the version, then dispatches the exact tagged commit. It publishes only
missing packages, core first. A failed partial release can be retried only while
the prepared commit remains at the tip of `main`; otherwise reconcile manually.

The baseline packages must first exist on npm and be tagged in Git. Releases
use `feat`, `fix` and `perf` Conventional Commits touching each package and
the package's manual `Unreleased` notes; other commit types do not trigger a
release. Manual minor/major versions must match in both manifests. Existing
changelog history is preserved. A coordinated release also updates the package
without individual changes.

The consuming workflows initially reference `workspace-release-v1`, which must
be created from the deployed actions commit or replaced with its immutable SHA
before activation. Do not enable publication before the initial npm releases,
tag and Trusted Publishing configuration are complete.

## License

[Proprietary software](./LICENSE). Public access to the source does not grant
permission to use it. Request prior written permission at [dev@doscientos.es](mailto:dev@doscientos.es).
