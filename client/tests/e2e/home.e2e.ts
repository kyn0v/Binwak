/**
 * Smoke E2E for the V2 main tab shell (home / optional plaza / profile).
 *
 * Verifies the app boots past onboarding, renders the expected number of bottom
 * tabs (`2` when `ENABLE_PLAZA = false`, `3` when `ENABLE_PLAZA = true`), shows
 * the board title and N×N grid cells, and switches cleanly to the profile tab.
 * Runs against a real runtime via uni-automator (`program`/`uni` are globals).
 *
 * Prereqs (mp-weixin): enable WeChat DevTools service port with the IDE logged in.
 */
import { ENABLE_PLAZA } from '../../src/config/features'
import {
  FIXTURE_BOARD_TITLE,
  FIXTURE_GRID_SIZE,
  TAB_INDEX,
  gotoMain,
  seedFixtures,
  switchTab,
} from './helpers'

declare const program: any

describe('main tab shell (smoke)', () => {
  let page: any

  beforeAll(async () => {
    await seedFixtures()
    page = await gotoMain()
  }, 120000)

  it('lands on the main page (not redirected to welcome)', async () => {
    const current = await program.currentPage()
    expect(current.path).toContain('pages/index/index')
  })

  it('renders the bottom tab bar with the expected tab count', async () => {
    const tabs = await page.$$('.tab-item')
    expect(tabs.length).toBe(ENABLE_PLAZA ? 3 : 2)
  })

  it('shows the home header and board title', async () => {
    const title = await page.$('.title-art')
    expect(title).toBeTruthy()
    expect(await title.text()).toContain('Binwak')

    const boardTitle = await page.$('.board-title-text')
    expect(boardTitle).toBeTruthy()
    expect(await boardTitle.text()).toBe(FIXTURE_BOARD_TITLE)
  })

  it('renders the N×N grid cells', async () => {
    const cells = await page.$$('.cell')
    expect(cells.length).toBe(FIXTURE_GRID_SIZE * FIXTURE_GRID_SIZE)
  })

  ;(ENABLE_PLAZA ? it : it.skip)('switches to the plaza tab', async () => {
    if (TAB_INDEX.plaza === undefined) {
      throw new Error('TAB_INDEX.plaza is undefined while ENABLE_PLAZA is enabled')
    }
    await switchTab(page, TAB_INDEX.plaza)
    const title = await page.$('.plaza-title')
    expect(title).toBeTruthy()
  })

  it('switches to the profile tab cleanly', async () => {
    await switchTab(page, TAB_INDEX.profile)
    const current = await program.currentPage()
    expect(current.path).toContain('pages/index/index')

    const profilePage = await page.$('.profile-page')
    expect(profilePage).toBeTruthy()
    const username = await page.$('.username')
    expect(username).toBeTruthy()
  })
})
