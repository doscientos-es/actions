import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { renderRelease } from '@doscientos/changelog/bin/changelog.mjs'

import { checkManifest } from '../scripts/check-workspace-pack.mjs'
import { planWorkspace, registryVersions } from '../scripts/workspace-release.mjs'

const changelog = '# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Original notes.\n'
const pkg = (name, sections = [], versions = ['0.1.0']) => ({
  name,
  version: '0.1.0',
  changelog,
  sections,
  published: new Set(versions),
})
const input = () => ({
  packages: [
    pkg('@scope/core', [{ title: 'Correcciones', items: ['Fix access'] }]),
    pkg('@scope/adapter'),
  ],
  lastTag: '0.1.0',
  atTag: false,
  prepared: false,
  date: '2026-11-29',
  renderRelease,
})

test('coordinates versions and preserves legacy and manual notes', () => {
  const args = input()
  args.packages[1].changelog = changelog.replace(
    '## Unreleased\n\n',
    '## Unreleased\n\n- Manual note.\n\n',
  )
  const plan = planWorkspace(args)
  assert.equal(plan.mode, 'prepare')
  assert.equal(plan.version, '0.1.1')
  assert.match(plan.changelogs[0], /Fix access/)
  assert.match(plan.changelogs[1], /Manual note/)
  for (const text of plan.changelogs) {
    assert.match(text, /— v0\.1\.1/)
    assert.match(text, /Original notes/)
  }
})

test('requires a valid baseline and refuses inconsistent registry or versions', () => {
  const args = input()
  assert.throws(() => planWorkspace({ ...args, lastTag: undefined }), /Bootstrap/)
  args.packages[0].published.add('0.1.2')
  assert.throws(() => planWorkspace(args), /advanced/)
  args.packages[0].published.delete('0.1.2')
  args.packages[1].version = '0.2.0'
  assert.throws(() => planWorkspace(args), /same stable version/)
})

test('retains explicit version bumps and ignores maintenance-only changes', () => {
  const args = input()
  args.packages.forEach((p) => {
    p.sections = []
  })
  assert.equal(planWorkspace(args).mode, 'noop')
  args.packages.forEach((p) => {
    p.version = '0.2.0'
  })
  assert.equal(planWorkspace(args).version, '0.2.0')
})

test('resumes only missing packages from the exact prepared tagged commit', () => {
  const args = input()
  args.packages[1].published.clear()
  assert.throws(() => planWorkspace(args), /still pending/)
  assert.deepEqual(planWorkspace({ ...args, atTag: true, prepared: true }), {
    mode: 'resume',
    version: '0.1.0',
    remaining: [false, true],
  })
})

test('registry errors fail closed', async () => {
  const response =
    (status, body = {}) =>
    async () =>
      new Response(JSON.stringify(body), { status })
  await assert.rejects(registryVersions('@scope/core', response(404)), /Bootstrap/)
  await assert.rejects(registryVersions('@scope/core', response(503)), /Could not verify/)
  await assert.rejects(
    registryVersions('@scope/core', response(200, { name: '@scope/core', versions: {} })),
    /Unexpected/,
  )
  assert.deepEqual(
    [
      ...(await registryVersions(
        '@scope/core',
        response(200, { name: '@scope/core', versions: { '0.1.0': {} } }),
      )),
    ],
    ['0.1.0'],
  )
})

test('packaged adapter references the matching core version', () => {
  const manifest = {
    name: '@scope/adapter',
    version: '0.1.1',
    dependencies: { '@scope/core': '^0.1.1' },
  }
  checkManifest(manifest, '@scope/adapter', '0.1.1', '@scope/core')
  assert.throws(() =>
    checkManifest(
      { ...manifest, dependencies: { '@scope/core': 'workspace:^' } },
      '@scope/adapter',
      '0.1.1',
      '@scope/core',
    ),
  )
  assert.throws(() =>
    checkManifest(
      { ...manifest, dependencies: { '@scope/core': '^0.1.0' } },
      '@scope/adapter',
      '0.1.1',
      '@scope/core',
    ),
  )
})

test('prepares, commits and resumes an exact release and rejects a stale main', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'workspace-release-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const remote = join(temp, 'origin.git'),
    author = join(temp, 'author'),
    checkout = join(temp, 'checkout')
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git(temp, 'init', '--bare', '--initial-branch=main', remote)
  git(temp, 'clone', remote, author)
  const config = (cwd) => {
    git(cwd, 'config', 'user.name', 'Fixture')
    git(cwd, 'config', 'user.email', 'fixture@example.test')
  }
  config(author)
  writeFileSync(join(author, 'package.json'), '{"private":true}\n')
  for (const kind of ['core', 'adapter']) {
    const dir = join(author, 'packages', kind)
    mkdirSync(dir, { recursive: true })
    const manifest = {
      name: `@scope/${kind}`,
      version: '0.1.0',
      ...(kind === 'adapter' ? { dependencies: { '@scope/core': 'workspace:^' } } : {}),
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    writeFileSync(join(dir, 'CHANGELOG.md'), changelog)
  }
  git(author, 'add', '.')
  git(author, 'commit', '-m', 'chore: baseline')
  git(author, 'tag', '-a', 'v0.1.0', '-m', 'baseline')
  writeFileSync(join(author, 'packages/core/code'), 'fixed')
  git(author, 'add', '.')
  git(author, 'commit', '-m', 'fix(core): secure access')
  const source = git(author, 'rev-parse', 'HEAD')
  git(author, 'push', 'origin', 'main', '--follow-tags')
  git(temp, 'clone', remote, checkout)
  config(checkout)
  symlinkSync(
    resolve('node_modules'),
    join(checkout, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const mock = join(temp, 'mock.mjs')
  writeFileSync(
    mock,
    `globalThis.fetch = async (url) => { const name = decodeURIComponent(new URL(url).pathname.slice(1)); return Response.json({ name, versions: JSON.parse(process.env.FIXTURE_VERSIONS)[name] }); }`,
  )
  const script = fileURLToPath(new URL('../scripts/workspace-release.mjs', import.meta.url))
  const cli = (command, sha, core, adapter) =>
    spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, script, command], {
      cwd: checkout,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_SHA: sha,
        EXPECTED_SOURCE_SHA: '',
        RELEASE_PACKAGES: 'packages/core\npackages/adapter',
        FIXTURE_VERSIONS: JSON.stringify({ '@scope/core': core, '@scope/adapter': adapter }),
      },
    })
  const old = { '0.1.0': {} },
    next = { ...old, '0.1.1': {} }
  const prepared = cli('prepare', source, old, old)
  assert.equal(prepared.status, 0, prepared.stderr)
  assert.match(prepared.stdout, /prepare: prepare v0.1.1/)
  assert.match(readFileSync(join(checkout, 'packages/core/CHANGELOG.md'), 'utf8'), /Secure access/)
  assert.equal(
    JSON.parse(readFileSync(join(checkout, 'packages/adapter/package.json'), 'utf8')).version,
    '0.1.1',
  )
  git(checkout, 'add', 'packages')
  git(checkout, 'commit', '-m', 'chore(release): v0.1.1 [skip ci]')
  git(checkout, 'tag', '-a', 'v0.1.1', '-m', 'release')
  git(
    checkout,
    'push',
    '--atomic',
    'origin',
    'HEAD:refs/heads/main',
    'refs/tags/v0.1.1:refs/tags/v0.1.1',
  )
  const sha = git(checkout, 'rev-parse', 'HEAD')
  const resume = cli('verify', sha, next, old)
  assert.equal(resume.status, 0, resume.stderr)
  assert.match(resume.stdout, /verify: resume v0.1.1/)
  assert.match(cli('verify', sha, next, next).stdout, /verify: noop v0.1.1/)
  git(author, 'pull', '--ff-only', 'origin', 'main')
  writeFileSync(join(author, 'new-file'), 'newer')
  git(author, 'add', 'new-file')
  git(author, 'commit', '-m', 'feat: advance main')
  git(author, 'push', 'origin', 'main')
  assert.match(cli('verify', sha, next, old).stderr, /main advanced/)
  writeFileSync(join(checkout, 'candidate'), 'stale')
  git(checkout, 'add', 'candidate')
  git(checkout, 'commit', '-m', 'chore: stale candidate')
  git(checkout, 'tag', '-a', 'v0.1.2', '-m', 'stale candidate')
  const rejected = spawnSync(
    'git',
    [
      'push',
      '--atomic',
      `--force-with-lease=refs/heads/main:${sha}`,
      'origin',
      'HEAD:refs/heads/main',
      'refs/tags/v0.1.2:refs/tags/v0.1.2',
    ],
    { cwd: checkout },
  )
  assert.notEqual(rejected.status, 0)
  assert.equal(git(temp, '--git-dir', remote, 'tag', '--list', 'v0.1.2'), '')
  assert.equal(
    git(temp, '--git-dir', remote, 'rev-parse', 'refs/heads/main'),
    git(author, 'rev-parse', 'HEAD'),
  )
})
