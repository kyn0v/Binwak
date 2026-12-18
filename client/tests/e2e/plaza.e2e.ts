/**
 * Plaza tab layout E2E.
 *
 * Guards the flow-based flex layout: the header stack, category tabs, sort bar,
 * and content list must all render, and the discover/favorites switch must work.
 * The content list is a flex-1 scroll-view that fills the space below the header
 * stack, so the first card must never be occluded by the header.
 *
 * The plaza pulls its list from `/api/templates`, which is unreachable in the
 * offline test runtime, so we mock it (see mockPlazaTemplates) to render real
 * cards — without data the occlusion regression below cannot be exercised.
 */
import { ENABLE_PLAZA } from '../../src/config/features'
import {
  TAB_INDEX,
  gotoMain,
  mockPlazaTemplates,
  queryAllIn,
  queryIn,
  restorePlazaTemplates,
  seedFixtures,
  switchTab,
} from './helpers'

;(ENABLE_PLAZA ? describe : describe.skip)('plaza layout', () => {
  let page: any

  beforeAll(async () => {
    await seedFixtures()
    page = await gotoMain()
    // Mock AFTER login (gotoMain) but BEFORE the plaza tab mounts, so its
    // onMounted fetchTemplates() resolves against the fixture.
    await mockPlazaTemplates()
    if (TAB_INDEX.plaza === undefined) {
      throw new Error('TAB_INDEX.plaza is undefined while ENABLE_PLAZA is enabled')
    }
    await switchTab(page, TAB_INDEX.plaza) // 广场
    await page.waitFor(1500)
  }, 120000)

  afterAll(async () => {
    await restorePlazaTemplates()
  })

  it('renders the header stack (title + tabs + search)', async () => {
    expect(await queryIn(page, ['.plaza-tab-host'], '.plaza-header-stack')).toBeTruthy()
    expect(await queryIn(page, ['.plaza-tab-host'], '.plaza-title')).toBeTruthy()
    expect(await queryIn(page, ['.plaza-tab-host'], '.search-bar')).toBeTruthy()
  })

  it('renders the category tabs and sort bar', async () => {
    expect(await queryIn(page, ['.plaza-tab-host'], '.category-tabs')).toBeTruthy()
    expect(await queryIn(page, ['.plaza-tab-host'], '.sort-bar')).toBeTruthy()
  })

  it('renders template cards from the mocked list', async () => {
    const cards = await queryAllIn(page, ['.plaza-tab-host'], '.template-card')
    expect(cards.length).toBeGreaterThan(0)
  })

  it('does not let the header/sort bar occlude the first card', async () => {
    // In the flow layout the content scroll-view fills the space below the sort
    // bar, so the first card's top edge must sit at or below the sort bar's
    // bottom — never tucked behind the header stack.
    const sort = await queryIn(page, ['.plaza-tab-host'], '.sort-bar')
    const sortOffset = await sort.offset()
    const sortSize = await sort.size()
    const sortBottom = sortOffset.top + sortSize.height

    const firstCard = (await queryAllIn(page, ['.plaza-tab-host'], '.template-card'))[0]
    expect(firstCard).toBeTruthy()
    const cardOffset = await firstCard.offset()

    // Tolerance covers list padding plus sub-pixel rounding.
    expect(cardOffset.top).toBeGreaterThanOrEqual(sortBottom - 24)
  })

  it('switches to favorites and back to discover', async () => {
    const tabs = await queryAllIn(page, ['.plaza-tab-host'], '.top-tab')
    expect(tabs.length).toBe(2)
    await tabs[1].tap() // 我的收藏
    await page.waitFor(1000)
    // sort bar is discover-only; gone on favorites
    expect(await queryIn(page, ['.plaza-tab-host'], '.sort-bar')).toBeFalsy()
    await tabs[0].tap() // back to 发现
    await page.waitFor(1000)
    expect(await queryIn(page, ['.plaza-tab-host'], '.sort-bar')).toBeTruthy()
  })
})
