/**
 * Compact tree builder and utilities for hierarchical file displays (ChangesPane, HistoryPane, etc.)
 * Intelligently compacts single-child folders (e.g., `src/features/repos` into one node).
 */

export interface CompactTreeNode<T extends { path: string } = { path: string }> {
  id: string;
  name: string;
  path: string;
  isFolder: boolean;
  item?: T;
  /** Property alias for backward-compatibility in ChangesPane */
  entry?: T;
  /** Property alias for backward-compatibility in HistoryPane */
  file?: T;
  children: CompactTreeNode<T>[];
  allPaths: string[];
}

export function buildCompactTree<T extends { path: string }>(
  items: T[]
): CompactTreeNode<T>[] {
  if (items.length === 0) return [];

  interface RawNode {
    name: string;
    path: string;
    isFolder: boolean;
    item?: T;
    childrenMap: Map<string, RawNode>;
  }

  const rootMap = new Map<string, RawNode>();

  for (const item of items) {
    const parts = item.path.split(/[/\\]/);
    let currentMap = rootMap;
    let currentPath = "";

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      currentPath = currentPath ? `${currentPath}/${part}` : part;

      let node = currentMap.get(part);
      if (!node) {
        node = {
          name: part,
          path: currentPath,
          isFolder: !isFile,
          item: isFile ? item : undefined,
          childrenMap: new Map(),
        };
        currentMap.set(part, node);
      }
      if (!isFile) {
        currentMap = node.childrenMap;
      }
    }
  }

  function convertAndCompact(rawNodes: RawNode[]): CompactTreeNode<T>[] {
    const result: CompactTreeNode<T>[] = [];

    for (const rawNode of rawNodes) {
      let current = rawNode;
      let compactedName = current.name;

      while (current.isFolder && current.childrenMap.size === 1) {
        const singleChild = Array.from(current.childrenMap.values())[0];
        if (!singleChild.isFolder) break;
        compactedName = `${compactedName}/${singleChild.name}`;
        current = singleChild;
      }

      const children = convertAndCompact(Array.from(current.childrenMap.values()));
      const allPaths: string[] = [];
      if (current.item) {
        allPaths.push(current.item.path);
      }
      for (const child of children) {
        for (const p of child.allPaths) {
          allPaths.push(p);
        }
      }

      result.push({
        id: current.path,
        name: compactedName,
        path: current.path,
        isFolder: current.isFolder,
        item: current.item,
        entry: current.item,
        file: current.item,
        children,
        allPaths,
      });
    }

    result.sort((a, b) => {
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return result;
  }

  return convertAndCompact(Array.from(rootMap.values()));
}

/**
 * Recursively collects all folder paths in a tree into a map of `{ [path]: true }`.
 */
export function collectFolderPaths<T extends { path: string }>(
  nodes: CompactTreeNode<T>[]
): Record<string, boolean> {
  const result: Record<string, boolean> = {};
  function walk(list: CompactTreeNode<T>[]) {
    for (const node of list) {
      if (node.isFolder) {
        result[node.path] = true;
        walk(node.children);
      }
    }
  }
  walk(nodes);
  return result;
}
