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
