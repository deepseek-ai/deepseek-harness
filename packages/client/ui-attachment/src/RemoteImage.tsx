/** An image on the web that a result names: loaded without a Referer, linked to the page it was found on. @module */
import type { CSSProperties, ReactNode } from 'react'
import type { MessageImageSource } from '@deepseek-ai/dsh-client-ui-conversation/client'

/** The web image of a gallery entry. */
export type RemoteImageSpec = Extract<MessageImageSource, { readonly remote: unknown }>['remote']

/**
 * Render a web image in the box of the layout that owns it. The box links to the page the image was found on;
 * an image without one draws in a plain box.
 * @param props.remote - the image address and the page it was found on.
 * @param props.name - the image's display name.
 * @param props.className - box class of the owning layout.
 * @param props.variant - layout variant that the owning stylesheet selects on.
 * @param props.style - box size of a layout that sizes its boxes inline.
 * @param props.onError - called with the image address when the browser fails to load it.
 * @returns the linked box, or the plain one.
 */
export function RemoteImage({ remote, name, className, variant, style, onError }: {
  readonly remote: RemoteImageSpec
  readonly name: string
  readonly className: string | undefined
  readonly variant?: string | undefined
  readonly style?: CSSProperties | undefined
  readonly onError?: ((url: string) => void) | undefined
}): ReactNode {
  const picture = (
    <img src={remote.url} alt={name} loading="lazy" decoding="async" referrerPolicy="no-referrer" draggable={false}
      onError={() => { onError?.(remote.url) }} />
  )
  if (remote.href === undefined) {
    return <span className={className} data-variant={variant} data-remote="image" style={style}>{picture}</span>
  }
  return (
    <a className={className} data-variant={variant} data-remote="link" style={style}
      href={remote.href} target="_blank" rel="noopener noreferrer">{picture}</a>
  )
}
