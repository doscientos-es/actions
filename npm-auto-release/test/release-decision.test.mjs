import assert from 'node:assert/strict'
import test from 'node:test'

import { decideRelease } from '../scripts/release-decision.mjs'

test('bumps patch only when the version did not change in the pushed commit', () => {
  assert.deepEqual(decideRelease('0.1.0', '0.1.0'), { bumpPatch: true })
  assert.deepEqual(decideRelease('0.1.0', '0.2.0'), { bumpPatch: false })
  assert.deepEqual(decideRelease('', '1.0.0'), { bumpPatch: false })
})

test('rejects invalid package versions before publishing', () => {
  assert.throws(() => decideRelease('0.1.0', 'latest'), /valid SemVer/)
})
