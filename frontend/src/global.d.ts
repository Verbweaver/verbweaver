import type { ElectronAPI } from '@verbweaver/shared';

declare global {
  interface Window {
    /** Set by the desktop app's preload script; undefined in the web build. */
    electronAPI?: ElectronAPI;
  }
}

export {}; 

// Minimal typing for html-to-image to satisfy the type checker without installing types
declare module 'html-to-image' {
  export function toPng(node: HTMLElement, options?: {
    backgroundColor?: string;
    pixelRatio?: number;
    filter?: (element: Element) => boolean;
  }): Promise<string>;
}