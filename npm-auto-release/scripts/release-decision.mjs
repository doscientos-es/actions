const semver =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

export function decideRelease(previousVersion, currentVersion) {
  if (!semver.test(currentVersion)) {
    throw new Error(`package.json version is not valid SemVer: ${currentVersion}`)
  }

  return { bumpPatch: previousVersion !== '' && previousVersion === currentVersion }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const [previousVersion = '', currentVersion = ''] = process.argv.slice(2)
  const { bumpPatch } = decideRelease(previousVersion, currentVersion)
  console.log(`bump_patch=${bumpPatch}`)
}
