import { useEffect, useState } from 'react'
import Modal from './ui/Modal'
import Button from './ui/Button'
import Icon from './ui/Icon'
import { previewSourceDeletion, deleteSourceData } from '../utils/apiService'

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const LEGACY_SOURCES = ['google-fit', 'fitbit']

// "Delete my data" for one Data Source or Legacy Source: says what goes and what stays, then deletes it.
// If a Challenge still uses the data, it names every one instead.
const DeleteSourceDataModal = ({ source, name, onClose, onDeleted }) => {
  const [preview, setPreview] = useState(null)
  const [unknownWeights, setUnknownWeights] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isDeleting, setIsDeleting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    setIsLoading(true)
    setError('')
    previewSourceDeletion(source, { unknownWeights })
      .then((result) => current && setPreview(result))
      .catch((err) => {
        if (!current) return
        setPreview(null)
        setError(err.message)
      })
      .finally(() => current && setIsLoading(false))
    return () => { current = false }
  }, [source, unknownWeights])

  const handleDelete = async () => {
    setIsDeleting(true)
    setError('')
    try {
      onDeleted(await deleteSourceData(source, { unknownWeights }))
    } catch (err) {
      // A Challenge may have started since the preview.
      if (err.blocking) setPreview((prev) => ({ ...prev, blocking: err.blocking }))
      else setError(err.message)
      setIsDeleting(false)
    }
  }

  const blocking = preview?.blocking || []
  const canDelete = Boolean(preview) && blocking.length === 0

  return (
    <Modal
      isOpen
      onClose={onClose}
      dismissable={!isDeleting}
      title={`Delete ${name} data`}
      icon="trash"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={isDeleting}>
            {canDelete ? 'Cancel' : 'Close'}
          </Button>
          {canDelete && (
            <Button variant="danger" onClick={handleDelete} disabled={isLoading || isDeleting}>
              {isDeleting ? 'Deleting…' : 'Delete my data'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm text-ink" aria-busy={isLoading}>
        {error && (
          <div className="callout callout-danger" role="alert">
            <Icon name="alert-circle" className="mt-0.5 h-5 w-5 shrink-0" />
            <p>{error}</p>
          </div>
        )}
        {!preview && isLoading && <div className="skeleton h-36" />}

        {blocking.length > 0 && (
          <div className="callout callout-warning" role="alert">
            <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <p className="font-semibold">
                {blocking.length === 1 ? 'A challenge still uses this data' : `${blocking.length} challenges still use this data`}
              </p>
              <ul className="my-1 list-disc pl-5">
                {blocking.map((c) => <li key={c.challengeId}>{c.name}</li>)}
              </ul>
              <p className="opacity-90">
                For each one, leave it or wait for its Official Result. After that you can delete straight away. If you are its Challenge Admin,
                hand over that role or delete the challenge first.
              </p>
            </div>
          </div>
        )}

        {canDelete && (
          <>
            <div>
              <p className="font-semibold">This will be deleted for good:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
                <li>
                  Steps and workouts of {count(preview.days, 'day')}
                  {preview.unknownDays > 0 && `, ${preview.unknownDays} of them older days that don't say which source they came from`}
                </li>
                <li>{count(preview.weights, 'weight')} synced from {name}</li>
                <li>{count(preview.cards, 'automatic chat message')} about those days</li>
                <li>FitApp's connection to {name}{source === 'oura' && ', and the record that you agreed to share this data'}</li>
              </ul>
            </div>
            <div>
              <p className="font-semibold">This stays:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
                <li>Weights you typed in ({preview.typedWeights}), and data from other sources</li>
                <li>Points, ranks and weight-change percentages of challenges that are over</li>
                <li>Your own chat messages, and the bot's step updates that list everyone</li>
              </ul>
            </div>
          </>
        )}

        {preview?.unknownWeights > 0 && (
          <label className="flex items-start gap-3 rounded-xl border border-line p-3">
            <input
              type="checkbox"
              className="mt-0.5 h-5 w-5 shrink-0"
              checked={unknownWeights}
              onChange={(e) => setUnknownWeights(e.target.checked)}
              disabled={isLoading || isDeleting}
            />
            <span>
              Also delete {count(preview.unknownWeights, 'weight')} that may have been typed in or synced. FitApp can't tell which.
            </span>
          </label>
        )}

        {canDelete && (
          <p className="text-xs text-ink-muted">
            {LEGACY_SOURCES.includes(source)
              ? `${name} is retired, so you can't connect it again and FitApp takes no more data from it. If it is still your data source, your steps stop syncing until you connect a new one.`
              : `If you only want to stop syncing and keep your data, disconnect instead. If you connect ${name} again later, your last 30 days are imported again.`}
          </p>
        )}
      </div>
    </Modal>
  )
}

export default DeleteSourceDataModal
