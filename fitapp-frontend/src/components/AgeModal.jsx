import { useId, useState } from 'react'
import Modal from './ui/Modal'
import Button from './ui/Button'

const MIN_AGE = 13 // as in the Terms of Service
const MAX_AGE = 100 // 220 - 100 is the lowest max heart rate the server accepts

// Shown before connecting a source, until a max heart rate is set. The age stays on this
// device: only the max heart rate worked out from it is sent and saved.
const AgeModal = ({ source, name, defaultMaxHeartRate, onClose, onSave, onSkip }) => {
  const id = useId()
  const [age, setAge] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const years = Number(age)
  const valid = age.trim() !== '' && Number.isInteger(years) && years >= MIN_AGE && years <= MAX_AGE

  const submit = async (e) => {
    e.preventDefault()
    if (!valid) {
      setError(`Enter your age as a whole number from ${MIN_AGE} to ${MAX_AGE}.`)
      return
    }
    setIsSaving(true)
    setError('')
    try {
      await onSave(220 - years)
    } catch (err) {
      setError(err.message)
      setIsSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissable={!isSaving}
      title="How old are you?"
      icon="heart-pulse"
      footer={
        <>
          <Button variant="secondary" onClick={onSkip} disabled={isSaving}>Skip</Button>
          <Button type="submit" form={`${id}-form`} disabled={isSaving}>{isSaving ? 'Saving…' : 'Continue'}</Button>
        </>
      }
    >
      <form id={`${id}-form`} onSubmit={submit} noValidate className="space-y-4 text-sm text-ink">
        <div>
          <label htmlFor={id} className="label">Your age</label>
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min={MIN_AGE}
            max={MAX_AGE}
            autoFocus
            value={age}
            onChange={(e) => { setAge(e.target.value); setError('') }}
            aria-invalid={Boolean(error)}
            aria-describedby={`${id}-result`}
            className="input w-32"
          />
          <p id={`${id}-result`} role="status" className={`mt-2 ${error ? 'text-red-600' : 'text-ink-muted'}`}>
            {error || (valid ? `Estimated max heart rate: ${220 - years} bpm` : 'Your estimated max heart rate will show here.')}
          </p>
        </div>
        <div className="space-y-2 rounded-xl bg-surface-2 p-4 text-ink-muted">
          <p className="font-semibold text-ink">Why we ask</p>
          <p>
            Max heart rate usually drops with age. FitApp estimates yours as 220 minus your age, and uses it to tell how hard a workout was for
            you, so that people of different ages are scored fairly.
          </p>
          {source === 'whoop' && (
            <p>WHOOP works out its own heart-rate zones, so FitApp only uses this if you later switch to another source.</p>
          )}
          <p>Your age stays on this device. FitApp saves only the max heart rate, and doesn't show it to other participants or send it to {name}.</p>
          <p>
            This is a rough estimate, not medical advice. If you know your real max heart rate, skip this and enter it in Data Source
            Settings after connecting. Once set, it can't change during a Points v2 challenge.
          </p>
          <p>If you skip this, FitApp uses {defaultMaxHeartRate} bpm.</p>
        </div>
      </form>
    </Modal>
  )
}

export default AgeModal
