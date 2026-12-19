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
