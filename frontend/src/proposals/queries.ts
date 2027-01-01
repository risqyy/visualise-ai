import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchJson } from '@/api/fetchJson'
import { queryKeys } from '@/api/queryKeys'
import type {
  ProjectId,
  ProposalFeedback,
  ProposalListResponse,
  ProposalResponse,
  ReviewCreateRequest,
  ThreadCreateRequest,
  ThreadMessageRequest,
  ThreadStatusRequest,
} from '@/api/types'

const projectPath = (projectId: ProjectId, path: string) =>
  `/projects/${encodeURIComponent(projectId)}/${path}`

/**
 * Agent replies do not travel through the event log, so no live event announces
 * them (ADR 0046). The open proposal is polled instead; nothing else is.
 */
const FEEDBACK_REFETCH_MS = 3000

export function useProposals(projectId: ProjectId) {
  return useInfiniteQuery({
    queryKey: [...queryKeys.proposals(projectId), 'list'],
    queryFn: ({ signal, pageParam }) =>
      fetchJson<ProposalListResponse>(projectPath(projectId, 'proposals'), {
        signal,
        query: { limit: 50, cursor: pageParam },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })
}

export function useProposal(projectId: ProjectId, proposalId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.proposal(projectId, proposalId ?? ''),
    queryFn: ({ signal }) =>
      fetchJson<ProposalResponse>(projectPath(projectId, 'proposal'), { signal, query: { proposalId } }),
    enabled: proposalId !== undefined,
  })
}

export function useProposalFeedback(projectId: ProjectId, proposalId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.proposalFeedback(projectId, proposalId ?? ''),
    queryFn: ({ signal }) =>
      fetchJson<ProposalFeedback>(projectPath(projectId, 'proposal-feedback'), { signal, query: { proposalId } }),
    enabled: proposalId !== undefined,
    refetchInterval: FEEDBACK_REFETCH_MS,
  })
}

type FeedbackWrite =
  | { path: 'threads'; body: ThreadCreateRequest }
  | { path: 'messages'; body: ThreadMessageRequest }
  | { path: 'status'; body: ThreadStatusRequest }
  | { path: 'reviews'; body: ReviewCreateRequest }

/** Every write answers with the complete feedback, which replaces the cache. */
export function useFeedbackWrite(projectId: ProjectId) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ path, body }: FeedbackWrite) =>
      fetchJson<ProposalFeedback>(projectPath(projectId, `proposal-feedback/${path}`), { body }),
    onSuccess: async (feedback) => {
      const key = queryKeys.proposalFeedback(projectId, feedback.proposalId)
      // A poll that started before the write must not bring the old state back.
      await queryClient.cancelQueries({ queryKey: key })
      queryClient.setQueryData(key, feedback)
      void queryClient.invalidateQueries({ queryKey: [...queryKeys.proposals(projectId), 'list'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.projectDetail(projectId) })
    },
  })
}
