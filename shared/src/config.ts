/**
 * Backend URL resolution for the desktop (Electron) and web builds
 */

/** True when running inside the Electron desktop app (preload exposes window.electronAPI). */
export const isElectron = (): boolean => {
  return typeof window !== 'undefined' && (window as any).electronAPI !== undefined;
};

/** Development overrides for the web build, from VITE_API_URL / VITE_WS_URL. */
export interface WebUrlOverrides {
  apiUrl?: string;
  wsUrl?: string;
}

export class ConfigManager {
  private static instance: ConfigManager;
  private backendUrl: string | null = null;
  private wsUrl: string | null = null;
  private webOverrides: WebUrlOverrides = {};

  private constructor() {}

  static getInstance(): ConfigManager {
    if (!ConfigManager.instance) {
      ConfigManager.instance = new ConfigManager();
    }
    return ConfigManager.instance;
  }

  /**
   * Shared is compiled by tsc, so it can't read import.meta.env itself; the frontend
   * passes the Vite variables in at startup. They only apply to web development on localhost.
   */
  setWebOverrides(overrides: WebUrlOverrides): void {
    this.webOverrides = { ...overrides };
  }

  async initializeForElectron(): Promise<void> {
    if (!isElectron()) return;

    try {
      // Wait a bit for Electron API to be available
      let attempts = 0;
      const maxAttempts = 10;
      
      while (attempts < maxAttempts) {
        const electronAPI = (window as any).electronAPI;
        if (electronAPI && electronAPI.getStoreValue) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
        attempts++;
      }
      
      if (attempts >= maxAttempts) {
        throw new Error('Electron API not available after maximum attempts');
      }

      const electronAPI = (window as any).electronAPI;
      
      // Get the backend URL from electron store
      const storedUrl = await electronAPI.getStoreValue('backendUrl');
      if (storedUrl) {
        this.backendUrl = storedUrl;
        this.wsUrl = storedUrl.replace('http://', 'ws://');
        console.log('[ConfigManager] Using stored backend URL:', storedUrl);
        return;
      }
      
      // If not stored, check backend status
      const status = await electronAPI.getBackendStatus();
      if (status.running && status.port) {
        this.backendUrl = `http://127.0.0.1:${status.port}`;
        this.wsUrl = `ws://127.0.0.1:${status.port}`;
        // Store for future use
        await electronAPI.setStoreValue('backendUrl', this.backendUrl);
        console.log('[ConfigManager] Backend detected and URL stored:', this.backendUrl);
      } else {
        console.warn('[ConfigManager] Backend not running, using fallback URL');
        // Use fallback URL if backend is not running
        this.backendUrl = 'http://127.0.0.1:8000';
        this.wsUrl = 'ws://127.0.0.1:8000';
      }
    } catch (error) {
      console.error('Failed to initialize Electron backend URL:', error);
      // Use fallback URL on error
      this.backendUrl = 'http://127.0.0.1:8000';
      this.wsUrl = 'ws://127.0.0.1:8000';
    }
  }

  getApiBaseUrl(): string {
    // For Electron, use the dynamic backend URL
    if (isElectron() && this.backendUrl) {
      const url = `${this.backendUrl}/api/v1`;
      // Ensure we don't return file:// URLs (which indicate an error)
      if (url.startsWith('file://')) {
        console.warn('[ConfigManager] Detected file:// URL, using fallback');
        return 'http://127.0.0.1:8000/api/v1';
      }
      return url;
    }
    
    // For web production, use relative URLs
    if (typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
      return '/api/v1';
    }
    
    // For web development, use the Vite override if set
    if (this.webOverrides.apiUrl) {
      return this.webOverrides.apiUrl;
    }

    // Fallback to default development URL
    return 'http://localhost:8000/api/v1';
  }

  getWsUrl(): string {
    // For Electron, use the dynamic WebSocket URL
    if (isElectron() && this.wsUrl) {
      return `${this.wsUrl}/ws`;
    }
    
    // For web production
    if (typeof window !== 'undefined' && window.location.hostname !== 'localhost') {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${protocol}//${window.location.host}/ws`;
    }
    
    // For web development, use the Vite override if set
    if (this.webOverrides.wsUrl) {
      return this.webOverrides.wsUrl;
    }

    // Fallback to default development URL
    return 'ws://localhost:8000/ws';
  }

  isElectronApp(): boolean {
    return isElectron();
  }
}

// Create and export singleton instance
export const configManager = ConfigManager.getInstance();

// Initialize for Electron on module load
if (typeof window !== 'undefined' && isElectron()) {
  // Delay initialization slightly to ensure Electron API is available
  setTimeout(() => {
    configManager.initializeForElectron().catch(console.error);
  }, 100);
}

// Helper functions
export function getApiUrl(): string {
  return configManager.getApiBaseUrl();
}

export function getWsUrl(): string {
  return configManager.getWsUrl();
} 