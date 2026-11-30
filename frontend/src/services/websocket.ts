import React from 'react';
import { create } from 'zustand';
import { WebSocketEventType, getWsUrl, isElectron } from '@verbweaver/shared';
import { useNodeStore } from '../store/nodeStore';
import { useAuthStore } from './auth';
import toast from 'react-hot-toast';

interface WebSocketState {
  socket: WebSocket | null;
  isConnected: boolean;
  connectionError: string | null;
  connect: (projectId: string) => void;
  disconnect: () => void;
  send: (event: any) => void;
}

// Reconnect state (issue #172): the project the app wants a socket for, and a pending retry
const RECONNECT_MS = 5000;
let wantedProjectId: string | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

export const useWebSocketStore = create<WebSocketState>((set, get) => ({
  socket: null,
  isConnected: false,
  connectionError: null,

  connect: (projectId: string) => {
    const { socket, disconnect } = get();
    
    // Disconnect existing connection
    if (socket) {
      disconnect();
    }
    wantedProjectId = projectId;

    // Use the auth store's token (it persists under its own key, not 'auth-storage')
    const accessToken = useAuthStore.getState().accessToken;

    if (!accessToken) {
      set({ connectionError: 'No authentication token available' });
      return;
    }

    // Create new WebSocket connection with dynamic URL
    const wsUrl = getWsUrl();
    const ws = new WebSocket(`${wsUrl}/${encodeURIComponent(projectId)}?token=${encodeURIComponent(accessToken)}`);

    ws.onopen = () => {
      console.log('WebSocket connected');
      set({ socket: ws, isConnected: true, connectionError: null });
    };

    ws.onclose = (event) => {
      // Ignore close events from a socket this store has already replaced
      if (get().socket !== ws) return;
      console.log('WebSocket disconnected');
      set({ socket: null, isConnected: false });
      // Reconnect after a dropped connection (e.g. backend restart) while the project is open.
      // 4001 means the token was refused, so don't retry with the same one.
      if (wantedProjectId === projectId && event.code !== 4001) {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (wantedProjectId === projectId) get().connect(projectId);
        }, RECONNECT_MS);
      }
    };

    ws.onerror = (error) => {
      console.error('WebSocket error:', error);
      set({ connectionError: 'WebSocket connection failed' });
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleWebSocketMessage(message);
      } catch (error) {
        console.error('Failed to parse WebSocket message:', error);
      }
    };

    set({ socket: ws });
  },

  disconnect: () => {
    const { socket } = get();
    wantedProjectId = null;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (socket) {
      socket.close();
      set({ socket: null, isConnected: false });
    }
  },

  send: (event: any) => {
    const { socket, isConnected } = get();
    if (socket && isConnected) {
      socket.send(JSON.stringify(event));
    }
  }
}));

// Every change notice goes through the store's debounced refresh, so a burst of
// messages leads to one reload
function refresh(paths: string[]) {
  useNodeStore.getState().handleExternalChange(paths);
}

// Handle incoming WebSocket messages
function handleWebSocketMessage(message: any) {
  const { type, data } = message;

  switch (type) {
    case 'connection':
      console.log('WebSocket connection status:', message.status);
      break;
      
    case 'file_change':
      // The backend batches outside changes to the project's files (issue #172)
      refresh(Array.isArray(message.paths) ? message.paths : []);
      break;

    case 'refresh_required':
      refresh([]);
      break;
      
    case 'pong':
      // Response to ping, connection is alive
      break;
      
    case 'error':
      console.error('WebSocket error:', data);
      toast.error(message.message || data?.message || 'WebSocket error occurred');
      break;
      
    // Legacy event types (for backwards compatibility)
    case WebSocketEventType.USER_JOIN:
      console.log('User joined:', data);
      break;
      
    case WebSocketEventType.USER_LEAVE:
      console.log('User left:', data);
      break;
      
    case WebSocketEventType.CURSOR_MOVE:
      // Update other users' cursor positions
      break;
      
    case WebSocketEventType.NODE_CREATE:
      // Add new node to graph
      refresh([]);
      break;
      
    case WebSocketEventType.NODE_UPDATE:
      // Update existing node
      refresh([]);
      break;
      
    case WebSocketEventType.NODE_DELETE:
      // Remove node from graph
      refresh([]);
      break;
      
    case WebSocketEventType.EDGE_CREATE:
      // Add new edge to graph
      refresh([]);
      break;
      
    case WebSocketEventType.EDGE_DELETE:
      // Remove edge from graph
      refresh([]);
      break;
      
    case WebSocketEventType.FILE_UPDATE:
      // Update file content
      refresh([]);
      break;
      
    case WebSocketEventType.TASK_CREATE:
    case WebSocketEventType.TASK_UPDATE:
    case WebSocketEventType.TASK_MOVE:
    case WebSocketEventType.TASK_DELETE:
      // Reload nodes since tasks are nodes
      refresh([]);
      break;
      
    case WebSocketEventType.COMMENT_CREATE:
      // Add new comment
      break;
      
    case WebSocketEventType.TYPING_START:
      // Show typing indicator
      break;
      
    case WebSocketEventType.TYPING_STOP:
      // Hide typing indicator
      break;
      
    default:
      console.warn('Unknown WebSocket event type:', type);
  }
}

// Hook to use WebSocket in components
export function useWebSocket(projectId?: string) {
  const { connect, disconnect, send, isConnected } = useWebSocketStore();

  // Auto-connect when projectId changes
  React.useEffect(() => {
    // Desktop watches files in the main process instead (see nodeStore.watchForChanges)
    if (projectId && !isElectron()) {
      connect(projectId);
      
      // Set up ping interval to keep connection alive
      const pingInterval = setInterval(() => {
        send({ type: 'ping' });
      }, 30000); // Ping every 30 seconds
      
      return () => {
        clearInterval(pingInterval);
        disconnect();
      };
    }
  }, [projectId, connect, disconnect, send]);

  return { send, isConnected };
} 