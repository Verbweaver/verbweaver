import type { FileNode as ApiFileNode } from '../api/editorApi'

/** A file or folder in the sidebar/selector trees. `loaded` marks folders whose children are fetched. */
export interface TreeNode {
  id: string
  name: string
  path: string
  type: 'file' | 'directory'
  children?: TreeNode[]
  loaded?: boolean
}

/** Converts the web API's file tree into TreeNodes. The API returns fully loaded folders. */
export const fromApiTree = (nodes: ApiFileNode[]): TreeNode[] =>
  nodes.map(node => ({
    id: node.path,
    name: node.name,
    path: node.path,
    type: node.type,
    children: node.children ? fromApiTree(node.children) : undefined,
    loaded: true,
  }))

/** Keeps only the nodes/ folder and everything inside it. */
export const onlyNodesFolder = (tree: TreeNode[]): TreeNode[] =>
  tree.filter(node => node.path === 'nodes' || node.path.startsWith('nodes/'))

/** Returns a copy of the set with the key added, or removed if it was there. */
export const toggleInSet = <T,>(set: Set<T>, key: T): Set<T> => {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}
