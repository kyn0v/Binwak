/**
 * Platform-agnostic content moderation & user feedback API service.
 */

import type {
  CreateFeedbackRequest,
  CreateFeedbackResponse,
  FeedbackIssueItem,
} from '../../../../shared/types'
import { requestJson } from './client'

export function checkContent(text: string): Promise<{ pass: boolean; message?: string }> {
  return requestJson<{ pass: boolean; message?: string }>('/api/moderation/check', {
    method: 'POST',
    data: { text },
  })
}

export function createFeedback(req: CreateFeedbackRequest): Promise<CreateFeedbackResponse> {
  return requestJson<CreateFeedbackResponse>('/api/feedback', {
    method: 'POST',
    data: req,
  })
}

export async function listMyFeedback(): Promise<FeedbackIssueItem[]> {
  const res = await requestJson<FeedbackIssueItem[] | { issues: FeedbackIssueItem[] }>(
    '/api/feedback/mine',
  )
  return Array.isArray(res) ? res : res.issues
}
