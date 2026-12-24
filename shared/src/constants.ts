/**
 * Shared constants for Verbweaver
 * All constant values should be defined here to ensure consistency across platforms
 */

// Project links
export const RELEASES_URL = 'https://github.com/Verbweaver/verbweaver/releases';

// Folder that holds the in-app Help guides
export const DOCS_FOLDER = 'docs';

// In-app Help guides (file names inside DOCS_FOLDER), one per view
export const HELP_DOCS = {
  EDITOR: 'editor.md',
  VIEWER: 'viewer.md',
  GRAPH: 'graph-view.md',
  TASKS: 'tasks.md',
  VERSION_CONTROL: 'version-control.md',
  COMPILER: 'compiler.md',
  SETTINGS: 'settings.md',
  FONTS: 'fonts.md',
  TEMPLATES: 'templates.md',
} as const;
export type HelpDoc = typeof HELP_DOCS[keyof typeof HELP_DOCS];

// Section ids (slugs of the "## <Sub-view>" headings) within HELP_DOCS.GRAPH
export const HELP_GRAPH_SECTIONS = {
  MIND_MAP: 'mind-map',
  OUTLINE: 'outline',
  GROUP: 'group',
  PROGRESSION: 'progression',
} as const;

/** Headings in the Version Control guide that the app opens directly */
export const HELP_VERSION_CONTROL_SECTIONS = {
  READING_CHANGES: 'seeing-what-changed',
} as const;

// Section ids within HELP_DOCS.TEMPLATES
export const HELP_TEMPLATES_SECTIONS = {
  /** How to write a Compiler template */
  WRITING: 'how-a-template-works',
} as const;

// UI configuration
export const SIDEBAR_WIDTH_DEFAULT = 240;
export const SIDEBAR_WIDTH_MIN = 180;
export const SIDEBAR_WIDTH_MAX = 400;
export const TAB_HEIGHT = 36;

// Task states
export const TASK_STATES = {
  TODO: 'todo',
  IN_PROGRESS: 'in-progress',
  REVIEW: 'review',
  DONE: 'done',
  ARCHIVED: 'archived',
} as const;

// Node types
export const NODE_TYPES = {
  FILE: 'file',
  FOLDER: 'folder',
  DIRECTORY: 'directory',
  TASK: 'task',
  NOTE: 'note',
  CHAPTER: 'chapter',
  CHARACTER: 'character',
  LOCATION: 'location',
  SCENE: 'scene',
  CUSTOM: 'custom',
} as const;

// Editor configuration
export const EDITOR_DEFAULT_FONT_SIZE = 14;

// Compiler formats
export const EXPORT_FORMATS = {
  PDF: 'pdf',
  DOCX: 'docx',
  ODT: 'odt',
  EPUB: 'epub',
  HTML: 'html',
  MARKDOWN: 'markdown',
} as const;

// Theme configuration
export const THEMES = {
  LIGHT: 'light',
  DARK: 'dark',
  HIGH_CONTRAST: 'high-contrast',
  COLORBLIND: 'colorblind',
} as const;

// Storage keys
export const STORAGE_KEYS = {
  ACTIVE_PROJECT: 'verbweaver_active_project',
  ACTIVE_PROJECT_PATH: 'verbweaver_active_project_path',
  THEME: 'verbweaver_theme',
  COMPILER_SELECTION: 'verbweaver_compiler_selection',
  EDITOR_HIDE_METADATA: 'verbweaver_editor_hide_metadata',
  EDITOR_LINKS_EXPANDED: 'verbweaver_editor_links_expanded',
  EDITOR_ATTACHMENTS_EXPANDED: 'verbweaver_editor_attachments_expanded',
  EDITOR_DETAILS_EXPANDED: 'verbweaver_editor_details_expanded',
  // 'false' once the guide beside Compiler templates is closed (#237)
  DIFF_GUIDE_OPEN: 'verbweaver_diff_guide_open',
  EDITOR_TEMPLATE_GUIDE_OPEN: 'verbweaver_editor_template_guide_open',
  // Followed by _<project>: folders open in the Editor's Files list
  EDITOR_OPEN_FOLDERS: 'verbweaver_editor_open_folders',
  VIEWER_LINKS_EXPANDED: 'verbweaver_viewer_links_expanded',
  VIEWER_ATTACHMENTS_EXPANDED: 'verbweaver_viewer_attachments_expanded',
  VIEWER_DETAILS_EXPANDED: 'verbweaver_viewer_details_expanded',
  PREVIEW_COLLAPSED_TABLES: 'verbweaver_preview_collapsed_tables',
  PREVIEW_SELECTED_TABS: 'verbweaver_preview_selected_tabs',
  GRAPH_HIDE_UPLOADS: 'verbweaver_graph_hide_uploads',
  GRAPH_RIGID_MODE: 'verbweaver_graph_rigid_mode',
  GRAPH_HIDE_COMPLETED_TASKS: 'verbweaver_graph_hide_completed_tasks',
  GRAPH_SHOW_ONE_WAY_LINKS: 'verbweaver_graph_show_one_way_links',
  GRAPH_OPTIONS_OPEN: 'verbweaver_graph_options_open',
  OPEN_COUNT: 'verbweaver_open_count',
  DONATION_PROMPT_SHOWN: 'verbweaver_donation_prompt_shown',
  // sessionStorage: guards the open count against double counting within one session
  SESSION_INCREMENTED: 'verbweaver_session_incremented',
} as const;
