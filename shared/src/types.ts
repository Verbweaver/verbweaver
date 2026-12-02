/**
 * Shared type definitions for Verbweaver
 */

import { TASK_STATES, NODE_TYPES, EXPORT_FORMATS, THEMES } from './constants';

export type TaskState = typeof TASK_STATES[keyof typeof TASK_STATES];
export type NodeType = typeof NODE_TYPES[keyof typeof NODE_TYPES];
export type ExportFormat = typeof EXPORT_FORMATS[keyof typeof EXPORT_FORMATS];
export type Theme = typeof THEMES[keyof typeof THEMES];

// Result of a desktop "Check for Updates" (IPC 'update:check').
// 'unsupported': not an installed build, so electron-updater skips the check.
export type UpdateCheckOutcome =
  | { status: 'available'; version: string; notes: string }
  | { status: 'current'; version: string }
  | { status: 'unsupported'; version: string }
  | { status: 'error'; message: string; detail: string };

// Markdown metadata format
export interface MarkdownMetadata {
  id: string;
  title: string;
  type: NodeType;
  tags?: string[];
  links?: string[];
  task?: TaskMetadata;
  created?: string;
  modified?: string;
  author?: string;
  [key: string]: any; // Allow custom metadata
}

// Task priority, lowest to highest
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

// Task metadata
export interface TaskMetadata {
  status: TaskState;
  assignee?: string;
  priority?: TaskPriority;
  dueDate?: string;
  completedDate?: string;
  startDate?: string;
  levelOfEffort?: string; // free text, up to 100 characters (e.g. "Small", "3 points")
  estimatedHours?: number;
  actualHours?: number;
  comments?: Comment[];
}

// Comment type for tasks
export interface Comment {
  id: string;
  author: string;
  content: string;
  timestamp: string;
  attachments?: Attachment[];
}

// Attachment type
export interface Attachment {
  id: string;
  filename: string;
  size: number;
  mimeType: string;
  url: string;
}

// Node representation in the graph
export interface GraphNode {
  id: string;
  type: NodeType;
  title: string;
  // Optional fields used by various views/stores in the app
  label?: string;
  metadata: MarkdownMetadata;
  data?: any;
  position?: { x: number; y: number };
  created?: string;
  modified?: string;
  tags?: string[];
  status?: string;
  style?: {
    color?: string;
    backgroundColor?: string;
    borderColor?: string;
  };
}

// Node styling
export interface NodeStyle {
  color?: string;
  backgroundColor?: string;
  borderColor?: string;
  shape?: 'circle' | 'square' | 'diamond' | 'hexagon';
  size?: number;
}

// Edge styling
export interface EdgeStyle {
  color?: string;
  width?: number;
  style?: 'solid' | 'dashed' | 'dotted';
  animated?: boolean;
  arrowShape?: 'triangle' | 'circle' | 'square' | 'none';
}

// Project configuration
export interface ProjectConfig {
  id: string;
  name: string;
  description?: string;
  gitRepository: GitConfig;
  created: string;
  modified: string;
  settings?: ProjectSettings;
}

// Git configuration
export interface GitConfig {
  type: 'local' | 'remote';
  path?: string;
  url?: string;
  branch?: string;
  credentials?: GitCredentials;
  autoPush?: boolean;
}

// Git credentials
export interface GitCredentials {
  username?: string;
  password?: string;
  sshKey?: string;
  token?: string;
}

// Project settings
export interface ProjectSettings {
  theme?: Theme;
  graphSettings?: GraphSettings;
  editorSettings?: EditorSettings;
  compilerSettings?: CompilerSettings;
}

// Graph settings
export interface GraphSettings {
  layout?: 'force' | 'hierarchical' | 'circular' | 'grid';
  nodeDefaults?: NodeStyle;
  edgeDefaults?: EdgeStyle;
  showLabels?: boolean;
  showMinimap?: boolean;
  physics?: boolean;
}

// Editor settings
export interface EditorSettings {
  fontSize?: number;
  fontFamily?: string;
  tabSize?: number;
  wordWrap?: boolean;
  theme?: string;
  autoSave?: boolean;
  autoSaveInterval?: number;
}

// Compiler settings
export interface CompilerSettings {
  defaultFormat?: ExportFormat;
  includeMetadata?: boolean;
  includeComments?: boolean;
  pageSize?: 'A4' | 'Letter' | 'Legal';
  margins?: Margins;
}

// Margins for documents
export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

// Task types are now in types/index.ts 