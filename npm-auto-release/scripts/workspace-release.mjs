import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const stable = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const title = (version) => `chore(release): v${version} [skip ci]`
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const compare = (a, b) => {
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}
const heading = (text, version) =>
  text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .some(
      (line) =>
        line === `## ${version}` ||
        line.startsWith(`## ${version} (`) ||
        (/ — v/.test(line) && line.endsWith(` — v${version}`)),
    )

export async function registryVersions(name, fetcher = fetch) {
  if (!/^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/.test(name))
    throw new Error('Invalid package name.')
  const response = await fetcher(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 404)
    throw new Error('Bootstrap both packages on npm before enabling automatic releases.')
  if (!response.ok) throw new Error(`Could not verify npm versions (HTTP ${response.status}).`)
  const body = await response.json()
  if (
    body.name !== name ||
    !body.versions ||
    Array.isArray(body.versions) ||
    typeof body.versions !== 'object' ||
    !Object.keys(body.versions).length
  )
    throw new Error('Unexpected npm registry response; refusing to publish.')
  return new Set(Object.keys(body.versions))
}

export function planWorkspace({ packages, lastTag, atTag, prepared, date, renderRelease }) {
  if (
    packages.length !== 2 ||
    !stable.test(packages[0].version) ||
    packages.some((p) => p.version !== packages[0].version)
  )
    throw new Error('Both packages must use the same stable version.')
  if (!lastTag) throw new Error('Bootstrap both packages and create the initial vX.Y.Z tag first.')
  const current = packages[0].version
  if (compare(current, lastTag) < 0) throw new Error('The package version went backwards.')
  if (packages.some((p) => [...p.published].some((v) => stable.test(v) && compare(v, lastTag) > 0)))
    throw new Error('npm has advanced past the last Git tag. Reconcile first.')
  if (packages.some((p) => !heading(p.changelog, lastTag)))
    throw new Error('Both changelogs must contain the baseline version.')
  const remaining = packages.map((p) => !p.published.has(lastTag))
  if (remaining.some(Boolean)) {
    if (!atTag || !prepared || current !== lastTag)
      throw new Error('A tagged release is still pending; resume from its exact prepared commit.')
    return { mode: 'resume', version: lastTag, remaining }
  }
  const blocks = packages.map((p) => [
    ...p.changelog.matchAll(/^## Unreleased[ \t]*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm),
  ])
  if (blocks.some((matches) => matches.length !== 1))
    throw new Error('Keep exactly one "## Unreleased" section in each changelog.')
  const hasChanges = packages.some((p, i) => p.sections.length || blocks[i][0][1].trim())
  if (!hasChanges && current === lastTag)
    return { mode: 'noop', version: current, remaining: [false, false] }
  const [major, minor, patch] = lastTag.split('.').map(Number)
  const version = current === lastTag ? `${major}.${minor}.${patch + 1}` : current
  if (
    !stable.test(version) ||
    packages.some((p) => p.published.has(version) || (current === lastTag && heading(p.changelog, version)))
  )
    throw new Error(`Version ${version} is not available for this release.`)
  const changelogs = packages.map((p, i) => {
    const block = blocks[i][0],
      manual = block[1].trim()
    const sections = p.sections.length
      ? p.sections
      : [{ title: 'Mejoras', items: ['Actualización de versión compartida.'] }]
    const rendered = renderRelease(date, `v${version}`, sections)
    return (
      p.changelog.slice(0, block.index) +
      `## Unreleased\n\n${rendered}${manual ? `${manual}\n\n` : ''}` +
      p.changelog.slice(block.index + block[0].length)
    )
  })
  return { mode: 'prepare', version, changelogs }
}

export function assertExactMain(expected) {
  if (!/^[0-9a-f]{40}$/.test(expected ?? '') || git('rev-parse', 'HEAD') !== expected)
    throw new Error('The checkout does not match the expected release SHA.')
  git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main')
  if (git('rev-parse', 'refs/remotes/origin/main') !== expected)
    throw new Error('main advanced; refusing an obsolete release.')
}

async function run() {
  const command = process.argv[2]
  if (command === 'guard') return assertExactMain(process.argv[3])
  if (!['prepare', 'verify'].includes(command))
    throw new Error('Expected prepare, verify or guard.')
  const expected = process.env.EXPECTED_SOURCE_SHA || process.env.GITHUB_SHA
  assertExactMain(expected)
  const dirs = (process.env.RELEASE_PACKAGES || '')
    .split('\n')
    .map((v) => v.trim())
    .filter(Boolean)
  if (
    dirs.length !== 2 ||
    new Set(dirs).size !== 2 ||
    dirs.some((dir) => !/^packages\/[a-z0-9-]+$/.test(dir))
  )
    throw new Error('Specify two distinct package directories in core-first order.')
  const require = createRequire(resolve('package.json'))
  const { buildReleases, parseCommit, renderRelease } = await import(
    pathToFileURL(require.resolve('@doscientos/changelog/bin/changelog.mjs')).href
  )
  let lastTag = git('tag', '--merged', 'HEAD')
    .split('\n')
    .filter((v) => v.startsWith('v') && stable.test(v.slice(1)))
    .map((v) => v.slice(1))
    .sort(compare)
    .at(-1)
  const ref = lastTag && `refs/tags/v${lastTag}`
  const tagCommit = ref && git('rev-parse', `${ref}^{commit}`)
  let packageFilesUnchanged = false
  if (tagCommit) {
    try {
      packageFilesUnchanged = git('merge-base', tagCommit, expected) === tagCommit
      if (packageFilesUnchanged) {
        execFileSync('git', ['diff', '--quiet', tagCommit, expected, '--', ...dirs], { stdio: 'ignore' })
      }
    } catch {
      packageFilesUnchanged = false
    }
  }
  const atTag = Boolean(ref && (tagCommit === expected || packageFilesUnchanged))
  const prepared = atTag && (git('show', '-s', '--format=%s', 'HEAD') === title(lastTag) || git('show', '-s', '--format=%s', tagCommit) === title(lastTag))
  const date = git('show', '-s', '--format=%cs', 'HEAD')
  const packages = await Promise.all(
    dirs.map(async (dir) => {
      const source = readFileSync(`${dir}/package.json`, 'utf8')
      const manifest = JSON.parse(source)
      const raw = ref
        ? git(
            'log',
            '--reverse',
            '--no-merges',
            '--format=%H%x1f%cI%x1f%s%x1f%b%x1e',
            `${ref}..HEAD`,
            '--',
            dir,
          )
        : ''
      const commits = raw
        .split('\x1e')
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => {
          const [sha, iso, subject, body = ''] = r.split('\x1f')
          return { sha, date: iso.slice(0, 10), subject, body }
        })
        .filter(
          (c) => parseCommit(c.subject, c.body) && !/\[skip (?:ci|release)\]/i.test(c.subject),
        )
      return {
        dir,
        source,
        manifest,
        ...manifest,
        changelog: readFileSync(`${dir}/CHANGELOG.md`, 'utf8').replace(/\r\n/g, '\n'),
        sections: buildReleases(commits, { release: manifest.version, date })[0]?.sections ?? [],
        published: await registryVersions(manifest.name),
      }
    }),
  )
  if (!packages[1].manifest.dependencies?.[packages[0].name]?.startsWith('workspace:'))
    throw new Error('The second package must depend on the first through workspace:.')
  if (!lastTag) {
    const commonPublished = [...packages[0].published].filter(
      (version) => stable.test(version) && packages[1].published.has(version),
    )
    lastTag = commonPublished.sort(compare).at(-1)
    if (!lastTag) throw new Error('Bootstrap both packages on npm before enabling automatic releases.')
  }
  const plan = planWorkspace({ packages, lastTag, atTag, prepared, date, renderRelease })
  if (command === 'verify' && (!atTag || !prepared || plan.mode === 'prepare'))
    throw new Error('Only the current prepared release commit can publish.')
  if (command === 'prepare' && plan.mode === 'prepare') {
    if (git('tag', '--list', `v${plan.version}`))
      throw new Error(`Tag v${plan.version} already exists.`)
    packages.forEach((p, i) => {
      const updated = p.source.replace(
        /("version"\s*:\s*")[^"]+("\s*[,}])/,
        (_, before, after) => `${before}${plan.version}${after}`,
      )
      if (JSON.parse(updated).version !== plan.version)
        throw new Error('Unable to update package version.')
      writeFileSync(`${p.dir}/package.json`, updated)
      writeFileSync(`${p.dir}/CHANGELOG.md`, plan.changelogs[i])
    })
  }
  console.log(`${command}: ${plan.mode} v${plan.version}`)
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `mode=${plan.mode}\nversion=${plan.version}\ncore=${plan.remaining?.[0] ?? false}\nadapter=${plan.remaining?.[1] ?? false}\ncore_name=${packages[0].name}\nadapter_name=${packages[1].name}\ncore_dir=${dirs[0]}\nadapter_dir=${dirs[1]}\n`,
    )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
