import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function checkManifest(manifest, name, version, coreName) {
  assert.equal(manifest.name, name, 'Unexpected package name in tarball')
  assert.equal(manifest.version, version, 'Unexpected package version in tarball')
  assert.doesNotMatch(
    JSON.stringify(manifest.dependencies ?? {}),
    /workspace:/,
    'Unresolved workspace dependency',
  )
  if (coreName)
    assert.ok(
      [version, `^${version}`].includes(manifest.dependencies?.[coreName]),
      'Adapter must depend on matching core',
    )
}

function run() {
  const { RUNNER_TEMP, VERSION, CORE_NAME, ADAPTER_NAME } = process.env
  for (const [name, core] of [
    [CORE_NAME, undefined],
    [ADAPTER_NAME, CORE_NAME],
  ]) {
    const filename = `${name.slice(1).replace('/', '-')}-${VERSION}.tgz`
    const tarball = join(RUNNER_TEMP, 'npm-packages', filename)
    const read = (path) => execFileSync('tar', ['-xOzf', tarball, path], { encoding: 'utf8' })
    checkManifest(JSON.parse(read('package/package.json')), name, VERSION, core)
    assert.match(read('package/CHANGELOG.md'), /^# /, 'Missing package changelog')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
