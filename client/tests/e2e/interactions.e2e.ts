/**
 * Interaction E2E for the V2 home (challenge) tab.
 *
 * Drives real user interactions against the mp-weixin runtime via uni-automator:
 * - Tapping a cell opens `CellCheckinModal` with tick, note, and location controls
 * - Entering Edit mode and tapping a cell opens `CellEditModal` with "🎲 灵感词"
 * - Opening `PolaroidExportModal` exposes the corner brand badge toggle
 * - Completing the final cell in a row via check-in triggers `BingoCelebration`
 */
import {
  FIXTURE_GRID_SIZE,
  gotoMain,
  seedBingoReadyBoard,
  seedFixtures,
} from './helpers'

describe('home interactions', () => {
  describe('cell check-in modal', () => {
    let page: any

    beforeAll(async () => {
      await seedFixtures()
      page = await gotoMain()
    }, 120000)

    it('opens check-in modal with tick, note, and location controls', async () => {
      const cells = await page.$$('.cell')
      expect(cells.length).toBe(FIXTURE_GRID_SIZE * FIXTURE_GRID_SIZE)

      // Cell 1 is incomplete in the seeded fixture, so the direct tick action renders.
      await cells[1].tap()
      await page.waitFor(600)

      expect(await page.$('.sheet')).toBeTruthy()
      const tickBtn = await page.$('.action-secondary')
      expect(tickBtn).toBeTruthy()
      expect(await tickBtn.text()).toContain('打勾')

      expect(await page.$('.note-textarea')).toBeTruthy()
      expect(await page.$('.location-input')).toBeTruthy()
      expect(await page.$('.save-btn')).toBeTruthy()

      const closeBtn = await page.$('.close-btn')
      expect(closeBtn).toBeTruthy()
      await closeBtn.tap()
      await page.waitFor(400)
      expect(await page.$('.sheet')).toBeFalsy()
    })
  })

  describe('edit mode and direct cell edit modal', () => {
    let page: any

    beforeAll(async () => {
      await seedFixtures()
      page = await gotoMain()
    }, 120000)

    it('enters edit mode and opens cell edit modal with 🎲 灵感词', async () => {
      const editToggle = await page.$('.edit-toggle-btn')
      expect(editToggle).toBeTruthy()
      await editToggle.tap()
      await page.waitFor(500)

      expect(await page.$('.edit-toolbar')).toBeTruthy()
      expect(await page.$('.edit-mode-badge')).toBeTruthy()

      const cells = await page.$$('.cell')
      expect(cells.length).toBe(FIXTURE_GRID_SIZE * FIXTURE_GRID_SIZE)
      await cells[1].tap()
      await page.waitFor(600)

      expect(await page.$('.panel')).toBeTruthy()
      expect(await page.$('.title-input')).toBeTruthy()

      const inspireBtn = await page.$('.inspire-btn')
      expect(inspireBtn).toBeTruthy()
      const inspireText = await page.$('.inspire-btn-text')
      expect(inspireText).toBeTruthy()
      expect(await inspireText.text()).toContain('🎲 灵感词')

      await inspireBtn.tap()
      await page.waitFor(300)

      const cancelBtn = await page.$('.footer-cancel')
      expect(cancelBtn).toBeTruthy()
      await cancelBtn.tap()
      await page.waitFor(400)
      expect(await page.$('.panel')).toBeFalsy()

      // Exit edit mode to leave board in normal state.
      const doneToggle = await page.$('.edit-toggle-btn')
      expect(doneToggle).toBeTruthy()
      await doneToggle.tap()
      await page.waitFor(400)
      expect(await page.$('.edit-toolbar')).toBeFalsy()
    })
  })

  describe('polaroid export modal', () => {
    let page: any

    beforeAll(async () => {
      await seedFixtures()
      page = await gotoMain()
    }, 120000)

    it('opens polaroid export modal and shows the corner badge toggle', async () => {
      const exportBtn = await page.$('.bottom-btn-secondary')
      expect(exportBtn).toBeTruthy()
      await exportBtn.tap()
      await page.waitFor(800)

      expect(await page.$('.modal-card')).toBeTruthy()
      const modalTitle = await page.$('.modal-title')
      expect(modalTitle).toBeTruthy()
      expect(await modalTitle.text()).toContain('导出拍立得')

      const toggleRow = await page.$('.toggle-row')
      expect(toggleRow).toBeTruthy()
      const toggleLabel = await page.$('.toggle-label')
      expect(toggleLabel).toBeTruthy()
      expect(await toggleLabel.text()).toContain('Binwak')
      expect(await page.$('.switch-track')).toBeTruthy()

      const closeBtn = await page.$('.close-btn')
      expect(closeBtn).toBeTruthy()
      await closeBtn.tap()
      await page.waitFor(400)
      expect(await page.$('.modal-card')).toBeFalsy()
    })
  })

  describe('Bingo celebration', () => {
    let page: any

    beforeAll(async () => {
      await seedBingoReadyBoard()
      page = await gotoMain()
    }, 120000)

    it('shows the celebration after completing the last cell of a row', async () => {
      // Cell index 3 is the final incomplete slot in row 0.
      const cells = await page.$$('.cell')
      expect(cells.length).toBeGreaterThanOrEqual(4)
      await cells[3].tap()
      await page.waitFor(600)

      const tickBtn = await page.$('.action-secondary')
      expect(tickBtn).toBeTruthy()
      await tickBtn.tap()
      await page.waitFor(1500)

      const overlay = await page.$('.bingo-overlay')
      expect(overlay).toBeTruthy()
    })
  })
})
