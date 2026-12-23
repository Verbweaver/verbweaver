// Loading and showing the guides in docs/, shared by the Help page and the Editor's template guide (#237)
import React, { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github.css';
import '../../styles/hljs-dark.css';
import '../../styles/markdown.css';
import axios from 'axios';
import { getApiUrl, isElectron } from '@verbweaver/shared';
import ImageViewer from './ImageViewer';

// Local DocFile type to avoid importing Electron preload from the frontend build
export type DocFile = {
  name: string;
  path: string;
  title?: string; // first H1 of the doc, else the file name
  type: 'file' | 'directory';
  children?: DocFile[];
};

const API_URL = (() => {
  try { return getApiUrl(); } catch { return ''; }
})();

export async function listHelpDocs(): Promise<DocFile[]> {
  if (isElectron() && window.electronAPI?.listDocs) return window.electronAPI.listDocs();
  const { data } = await axios.get<DocFile[]>(`${API_URL}/docs`);
  // On web the API reference page can answer here instead (see dev-docs/api.md)
  if (!Array.isArray(data)) throw new Error('The list of guides is not available.');
  return data;
}

export async function readHelpDoc(docPath: string): Promise<string> {
  if (isElectron() && window.electronAPI?.readDocContent) return window.electronAPI.readDocContent(docPath);
  return (await axios.get(`${API_URL}/docs/${docPath}`, { responseType: 'text' })).data;
}

// GitHub-style heading slug ("Mind Map" -> "mind-map") so `?section=` and `#anchor` links can target headings.
const slugify = (text: string) =>
  text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

const textOf = (children: React.ReactNode): string =>
  React.Children.toArray(children)
    .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : React.isValidElement<{ children?: React.ReactNode }>(c) ? textOf(c.props.children) : ''))
    .join('');

export const scrollToSection = (id: string, behavior: ScrollBehavior = 'smooth') => {
  document.getElementById(id)?.scrollIntoView({ behavior, block: 'start' });
};

const heading = (Tag: 'h1' | 'h2' | 'h3' | 'h4') =>
  function Heading(allProps: React.HTMLAttributes<HTMLHeadingElement> & { node?: unknown }) {
    const { children, ...props } = allProps;
    delete props.node; // react-markdown's AST node; not a DOM attribute
    return <Tag id={slugify(textOf(children))} {...props}>{children}</Tag>;
  };
const headingComponents = { h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4') };

// Gives every heading a unique id, like GitHub: a repeated "RACI Matrix" becomes "raci-matrix-1" (#137).
// Runs on the whole page at once, so ids don't depend on render order.
type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
const hastText = (node: HastNode): string =>
  node.type === 'text' ? node.value || '' : (node.children || []).map(hastText).join('');
function rehypeUniqueHeadingIds() {
  return (tree: HastNode) => {
    const seen = new Map<string, number>();
    const walk = (node: HastNode) => {
      if (node.type === 'element' && /^h[1-6]$/.test(node.tagName || '')) {
        const base = slugify(hastText(node));
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        node.properties = { ...node.properties, id: count ? `${base}-${count}` : base };
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

// Docs reference screenshots as `images/<name>`; returns <name>, or null for any other src
const docImageName = (src?: string): string | null => {
  const match = /^(?:\.\/)?images\/([^/\\]+)$/.exec(src || '');
  return match ? match[1] : null;
};

// Images live in docs/images: loaded over IPC on desktop, from the docs API on web
function DocImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const name = docImageName(src);
  const [dataUrl, setDataUrl] = useState<{ name: string; url: string } | null>(null);
  const [failedName, setFailedName] = useState<string | null>(null);
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    if (!name || !isElectron() || !window.electronAPI?.readDocImage) return;
    let cancelled = false;
    window.electronAPI.readDocImage(name)
      .then((url) => { if (!cancelled) setDataUrl({ name, url }); })
      .catch(() => { if (!cancelled) setFailedName(name); });
    return () => { cancelled = true; };
  }, [name]);

  const resolved = !name
    ? src
    : isElectron()
      ? (dataUrl?.name === name ? dataUrl.url : undefined)
      : `${API_URL}/docs/images/${encodeURIComponent(name)}`;

  if (name && failedName === name) {
    return <span className="text-muted-foreground italic">[Image unavailable: {alt || name}]</span>;
  }
  if (!resolved) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setViewing(true)}
        className="block p-0 border-0 bg-transparent cursor-zoom-in"
        title={title || 'Click to enlarge'}
        aria-label={`Enlarge image${alt ? `: ${alt}` : ''}`}
      >
        <img
          src={resolved}
          alt={alt || ''}
          onError={() => setFailedName(name)}
          className="rounded-md border border-border shadow-sm max-w-full h-auto hover:opacity-90 transition-opacity"
        />
      </button>
      {viewing && <ImageViewer src={resolved} alt={alt || ''} onClose={() => setViewing(false)} />}
    </>
  );
}

interface HelpDocumentProps {
  content: string;
  /** The guides that exist, so links to one that isn't shown on this platform become plain text */
  docFiles: DocFile[];
  /** A link to another guide was clicked */
  onOpenDoc: (docPath: string, section?: string) => void;
  /** A link to a heading of this guide was clicked */
  onOpenSection?: (id: string) => void;
}

/**
 * A guide's text. Kept between renders: rebuilding it (e.g. on every find-bar keystroke) made React
 * remount its headings, links and images, which moved the find hit mid-scroll. So pass callbacks
 * that stay the same between renders.
 */
export default function HelpDocument({ content, docFiles, onOpenDoc, onOpenSection = scrollToSection }: HelpDocumentProps) {
  return useMemo(() => (
    <ReactMarkdown
      remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
      rehypePlugins={[rehypeUniqueHeadingIds, rehypeHighlight]}
      components={{ 
        ...headingComponents,
        img: ({ src, alt, title }) => <DocImage src={typeof src === 'string' ? src : undefined} alt={alt} title={title} />,
        pre: ({ children, ...props }: any) => (
          <pre {...props} className="bg-muted p-4 rounded-lg overflow-x-auto text-sm">
            {children}
          </pre>
        ),
        a: ({ node, href, children, ...props }) => {
          if (href && href.startsWith('#')) {
            return (
              <a
                {...props}
                href={href}
                onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
                  e.preventDefault();
                  onOpenSection(decodeURIComponent(href.slice(1)));
                }}
                className="text-primary hover:underline cursor-pointer"
              >
                {children}
              </a>
            );
          }
          if (href && !href.startsWith('http') && !href.startsWith('#')) {
            const [docHref, anchor = ''] = href.split('#');
            const cleanedHref = docHref.replace(/^\.?\//, '');
            const targetFile = docFiles.find(f => f.path.toLowerCase() === cleanedHref.toLowerCase());
            if (targetFile) {
              return (
                <a
                  {...props}
                  href={targetFile.path}
                  onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
                    e.preventDefault();
                    onOpenDoc(targetFile.path, decodeURIComponent(anchor));
                  }}
                  className="text-primary hover:underline cursor-pointer"
                >
                  {children}
                </a>
              );
            }
            // e.g. a doc that isn't shown on this platform: keep the words, drop the link
            return <span>{children}</span>;
          }
          return (
            <a {...props} href={href} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
              {children}
            </a>
          );
        },
      }}
    >
      {content}
    </ReactMarkdown>
  ), [content, docFiles, onOpenDoc, onOpenSection]);
}
