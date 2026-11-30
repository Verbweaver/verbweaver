import { apiClient } from './client'

/** The signed-in user's preferences (web only; desktop keeps them in electron-store). */
export const usersApi = {
  getPreferences: async (): Promise<Record<string, any>> => {
    const response = await apiClient.get('/users/me/preferences')
    return response.data?.preferences || {}
  },

  /** Shallow-merges the given keys into the stored preferences. */
  updatePreferences: async (changes: Record<string, any>): Promise<Record<string, any>> => {
    const response = await apiClient.put('/users/me/preferences', changes)
    return response.data?.preferences || {}
  },
}
