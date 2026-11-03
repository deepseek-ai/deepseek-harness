/** A link rendered as a scannable QR code. */
import { useMemo } from 'react'
import { encode } from 'uqr'
import css from './ImConnector.module.css'

/** Light modules around the code, as the QR specification asks for. */
const QUIET_ZONE = 4

/**
 * Render one link as a QR code.
 * @param props.value - the text to encode.
 * @param props.label - accessible name of the image.
 * @returns an SVG image of the code.
 */
export function QrCode({ value, label }: { readonly value: string; readonly label: string }) {
  const { size, path } = useMemo(() => {
    const code = encode(value)
    const parts: string[] = []
    code.data.forEach((row, y) => {
      row.forEach((dark, x) => { if (dark) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`) })
    })
    return { size: code.size + QUIET_ZONE * 2, path: parts.join('') }
  }, [value])
  return (
    <svg className={css.qr} role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}
