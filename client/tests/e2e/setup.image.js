// Registers jest-image-snapshot's toMatchImageSnapshot matcher for visual
// regression tests. Loaded via jest's setupFilesAfterEnv.
// Supports both Jest's `-u` flag and `UPDATE_SNAPSHOTS=1`.
const { toMatchImageSnapshot } = require('jest-image-snapshot')

expect.extend({
  toMatchImageSnapshot(received, options) {
    if (process.env.UPDATE_SNAPSHOTS === '1' && this.snapshotState) {
      this.snapshotState._updateSnapshot = 'all'
    }
    return toMatchImageSnapshot.call(this, received, options)
  },
})
