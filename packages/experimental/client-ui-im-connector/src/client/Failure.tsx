/** One failed action: its localized summary and the Host's description. */
import { failureText, type Translate } from './copy.ts'
import css from './ImConnector.module.css'

/**
 * Render a failure.
 * @param props.error - what the action threw.
 * @param props.t - the page's translator.
 * @returns an alert with the summary and, when the Host sent one, its description.
 */
export function Failure({ error, t }: { readonly error: unknown; readonly t: Translate }) {
  const { summary, detail } = failureText(error, t)
  return (
    <div className={css.error} role="alert">
      <p>{summary}</p>
      {detail !== undefined && <small>{detail}</small>}
    </div>
  )
}
