import { useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import { UserContext } from '../context/UserContext'
import { fetchWithAuth, getApiUrl } from '../utils/apiService'

// A Participant's Points History in a Points v2 Challenge.
export const usePointsHistory = (challengeId, userId) => {
  const { user } = useContext(UserContext)
  return useQuery({
    queryKey: ['points-history', challengeId, userId, user?.sub],
    queryFn: async () => {
      const response = await fetchWithAuth(
        `${getApiUrl()}/api/leaderboard/${challengeId}/participants/${encodeURIComponent(userId)}/points-history`
      )
      if (!response.ok) throw new Error(`Failed to fetch points history: ${response.status}`)
      return response.json()
    },
    enabled: !!challengeId && !!userId && !!user?.sub,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
    retry: 1,
  })
}
