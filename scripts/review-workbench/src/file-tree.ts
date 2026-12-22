/** Directory nodes contain only files visible in the active review view. */
interface Folder {
  kind: 'folder'
  name: string
  path: string
  count: number
  children: FileNode[]
}

type FileNode = Folder | { kind: 'file'; name: string; index: number }

/**
 * Group the visible Git paths without renumbering the patches referenced by links.
 * A sole subdirectory shares its parent's row. A file always keeps its own row.
 * @param files - Patches in original report order.
 * @param indices - File indices selected by the current filter.
 * @returns Folders first, then files, sorted by name within each directory.
 */
export function buildFileTree(files: readonly { path: string }[], indices: readonly number[]): FileNode[] {
  const roots: FileNode[] = []
  const folders = new Map<string, Folder>()
  for (const index of indices) {
    const file = files[index]
    if (!file) throw new Error(`Missing patch for file ${index}`)
    const parts = file.path.split('/')
    const leaf = parts.pop()
    if (!leaf) throw new Error('Expected a Git file path')
    let children = roots
    let path = ''
    for (const name of parts) {
      path = path ? `${path}/${name}` : name
      let folder = folders.get(path)
      if (!folder) {
        folder = { kind: 'folder', name, path, count: 0, children: [] }
        folders.set(path, folder)
        children.push(folder)
      }
      folder.count++
      children = folder.children
    }
    children.push({ kind: 'file', name: leaf, index })
  }

  const order = new Intl.Collator('en', { numeric: true })
  function compact(nodes: FileNode[]) {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
      return order.compare(a.name, b.name)
    })
    for (const node of nodes) {
      if (node.kind === 'file') continue
      while (node.children.length === 1) {
        const child = node.children[0]
        if (child?.kind !== 'folder') break
        node.name += '/' + child.name
        node.path = child.path
        node.children = child.children
      }
      compact(node.children)
    }
  }
  compact(roots)
  return roots
}
