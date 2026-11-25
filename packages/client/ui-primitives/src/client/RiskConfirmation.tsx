/**
 * Controlled risk acknowledgement dialog shared by product surfaces that
 * must gate a sensitive action behind an explicit checkbox.
 */
import { Button } from './Button.tsx'
import { Checkbox } from './Checkbox.tsx'
import { Modal } from './Modal.tsx'
import css from './RiskConfirmation.module.css'

/** Auxiliary action offered beside a {@link RiskConfirmationDetail}, such as opening settings. */
export interface RiskConfirmationAction {
  /** Localized button label. */
  readonly label: string
  /** Invoked when the auxiliary button is clicked; it does not require acknowledgement. */
  readonly onAction: () => void
}

/** One labeled value shown below the description, such as a setting the confirmed action uses. */
export interface RiskConfirmationDetail {
  /** Localized label, including any locale-specific separator such as a trailing colon. */
  readonly label: string
  readonly value: string
  /** Optional inline action placed after the value. */
  readonly action?: RiskConfirmationAction | undefined
}

/** Caller-controlled checkbox, below the acknowledgement, that opts out of later confirmations. */
export interface RiskConfirmationRemember {
  /** Localized checkbox label. */
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}

/** Controlled props for {@link RiskConfirmation}. */
export interface RiskConfirmationProps {
  open: boolean
  title: string
  description: string
  acknowledgeLabel: string
  cancelLabel: string
  closeLabel: string
  confirmLabel: string
  /** Optional labeled value rendered below the description. */
  detail?: RiskConfirmationDetail | undefined
  /** Optional secondary note rendered below the detail. */
  note?: string | undefined
  /** Optional opt-out checkbox; it does not gate the confirm button, and the caller applies it on confirm. */
  remember?: RiskConfirmationRemember | undefined
  acknowledged: boolean
  disabled?: boolean
  onAcknowledgedChange: (acknowledged: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Render one in-page confirmation whose primary action is unavailable until
 * the caller-controlled acknowledgement is checked.
 * @param props - Controlled dialog copy, acknowledgement state, and callbacks.
 * @returns The warning modal element.
 */
export function RiskConfirmation({
  open,
  title,
  description,
  acknowledgeLabel,
  cancelLabel,
  closeLabel,
  confirmLabel,
  detail,
  note,
  remember,
  acknowledged,
  disabled = false,
  onAcknowledgedChange,
  onCancel,
  onConfirm,
}: RiskConfirmationProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      tone="warning"
      closeLabel={closeLabel}
      className={css.confirmation ?? ''}
      contentClassName={css.confirmationContent ?? ''}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            className={css.confirmAction}
            disabled={disabled || !acknowledged}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <p className={css.description}>{description}</p>
      {detail !== undefined && (
        <div className={css.detail}>
          <span className={css.detailText}>
            <span className={css.detailLabel}>{detail.label}</span>
            <span className={css.detailValue}>{detail.value}</span>
          </span>
          {detail.action !== undefined && (
            <button type="button" className={css.detailAction} onClick={detail.action.onAction}>
              {detail.action.label}
            </button>
          )}
        </div>
      )}
      {note !== undefined && <p className={css.note}>{note}</p>}
      <Checkbox
        className={css.acknowledgement}
        checked={acknowledged}
        disabled={disabled}
        modalAutofocus
        label={acknowledgeLabel}
        onChange={onAcknowledgedChange}
      />
      {remember !== undefined && (
        <Checkbox
          className={css.remember}
          checked={remember.checked}
          disabled={disabled}
          label={remember.label}
          onChange={remember.onChange}
        />
      )}
    </Modal>
  )
}
