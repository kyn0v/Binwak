/**
 * Feature flags — toggle in-progress features without removing their code.
 *
 * Keep flags here so a feature can be hidden from users while its
 * implementation stays in the tree, ready to be re-enabled later.
 */

/**
 * Public UGC template plaza (广场).
 *
 * Disabled by default in V2 while UGC moderation policy is evaluated separately.
 * See GitHub Issue #201 and docs/v2-architecture.md.
 */
export const ENABLE_PLAZA = false

/**
 * Template publishing (发布到广场 / 我发布的模板).
 *
 * Temporarily disabled: the authoring side is incomplete (e.g. users cannot
 * upload their own illustrations yet), so publishing produces low-quality
 * templates. The plaza tab itself stays available for browsing/applying
 * existing templates. Re-enable once authoring is complete. Tracked in the
 * template-publishing feature issue.
 *
 * Retained for V1 compatibility until Wave 3 removes legacy publishing UI.
 */
export const ENABLE_TEMPLATE_PUBLISHING = false
