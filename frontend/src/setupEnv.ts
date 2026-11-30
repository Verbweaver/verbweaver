// Imported first in main.tsx so the API clients, which read their base URL when their
// modules load, already see the Vite overrides. @verbweaver/shared is built with tsc and
// can't read import.meta.env itself.
import { configManager } from '@verbweaver/shared'

configManager.setWebOverrides({
  apiUrl: import.meta.env.VITE_API_URL || undefined,
  wsUrl: import.meta.env.VITE_WS_URL || undefined,
})
