/**
 * Visual regression E2E for the main tabs.
 *
 * Captures a full-screen screenshot of each enabled tab and diffs it against a
 * stored baseline (jest-image-snapshot). Baselines live in
 * `tests/e2e/__image_snapshots__` and are committed; a UI change that shifts
 * pixels fails the test with a diff.
 *
 * In V2 (`ENABLE_PLAZA = false`), only the 2-tab layout (`tab-home`,
 * `tab-profile`) is verified and `tab-plaza` is cleanly skipped.
 *
 * First run (or after an intentional V2 UI change) refreshes baselines:
 *   UPDATE_SNAPSHOTS=1 npm run test:e2e:mp -- visual.e2e
 *   # or: npm run test:e2e:mp -- visual.e2e -u
 *
 * NOTE: dynamic content (dates, nicknames, board progress) can cause false
 * diffs. The failureThreshold in imageSnapshotOptions absorbs antialiasing, but
 * large dynamic regions should be stabilized or excluded as the suite grows.
 */
import { ENABLE_PLAZA } from '../../src/config/features'
import {
  TAB_INDEX,
  gotoMain,
  imageSnapshotOptions,
  mockPlazaTemplates,
  restorePlazaTemplates,
  screenshotBuffer,
  seedFixtures,
  switchTab,
} from './helpers'

// jest-image-snapshot augments expect() at runtime via setup.image.js.
declare global {
  namespace jest {
    interface Matchers<R> {
      toMatchImageSnapshot(options?: Record<string, unknown>): R
    }
  }
}

describe('main tabs (visual regression)', () => {
  let page: any

  beforeAll(async () => {
    // Seed deterministic V2 cache first, then enter main so pages render fixed
    // content (reproducible pixels across runs).
    await seedFixtures()
    page = await gotoMain()
  }, 120000)

  it('home tab matches baseline', async () => {
    await switchTab(page, TAB_INDEX.index)
    const img = await screenshotBuffer()
    expect(img).toMatchImageSnapshot({
      ...imageSnapshotOptions,
      customSnapshotIdentifier: 'tab-home',
    })
  })

  ;(ENABLE_PLAZA ? it : it.skip)('plaza tab matches baseline', async () => {
    if (TAB_INDEX.plaza === undefined) {
      throw new Error('TAB_INDEX.plaza is undefined while ENABLE_PLAZA is enabled')
    }
    // The plaza list comes from /api/templates, which is offline in the test
    // runtime. Mock it before the tab mounts so the baseline captures real
    // cards (not an empty list), and always restore in finally so a snapshot
    // failure never leaks the stub into the profile tab test.
    await mockPlazaTemplates()
    try {
      await switchTab(page, TAB_INDEX.plaza)
      await page.waitFor(1500)
      const img = await screenshotBuffer()
      expect(img).toMatchImageSnapshot({
        ...imageSnapshotOptions,
        customSnapshotIdentifier: 'tab-plaza',
      })
    } finally {
      await restorePlazaTemplates()
    }
  })

  it('profile tab matches baseline', async () => {
    await switchTab(page, TAB_INDEX.profile)
    const img = await screenshotBuffer()
    expect(img).toMatchImageSnapshot({
      ...imageSnapshotOptions,
      customSnapshotIdentifier: 'tab-profile',
    })
  })
})
