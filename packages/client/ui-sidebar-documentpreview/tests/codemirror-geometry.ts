/** jsdom omits Range layout; browser tests own actual CodeMirror scrolling and wrapping geometry. */
export function installCodeMirrorGeometry(): () => void {
  const keys = ['getClientRects', 'getBoundingClientRect'] as const
  const originals = keys.map(key => Object.getOwnPropertyDescriptor(Range.prototype, key))
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] })
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
  return () => {
    keys.forEach((key, index) => {
      const descriptor = originals[index]
      if (descriptor === undefined) Reflect.deleteProperty(Range.prototype, key)
      else Object.defineProperty(Range.prototype, key, descriptor)
    })
  }
}
