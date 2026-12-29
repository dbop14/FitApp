import React, { useState, useEffect } from 'react'
import { fetchWithAuth, getApiUrl } from '../utils/apiService'
import Modal from './ui/Modal'
import Icon from './ui/Icon'
import LoadingSpinner from './ui/LoadingSpinner'
import { OURA_WEIGHT_NOTE } from '../utils/dataSources'
import { isWeighInDayToday, localYmd, WEIGHT_SOURCE_NAMES } from '../utils/weighIn'

/**
 * WeightInputModal Component
 * 
 * Handles weight confirmation for challenges on weigh-in days:
 * - Automatically fetches most recent weight from user's data source (Google Fit or Fitbit)
 * - Shows weight for user confirmation
 * - Allows manual entry if needed
 * - Only available on weigh-in days
 * 
 * Props:
 * @param {boolean} isOpen - Whether the modal is open
 * @param {function} onClose - Function to close the modal
 * @param {object} challenge - The challenge object
 * @param {function} onWeightSubmitted - Callback when weight is successfully submitted
 * @param {object} user - Current user object (includes dataSource: 'google-fit' | 'fitbit')
 */

const WeightInputModal = ({ isOpen, onClose, challenge, onWeightSubmitted, user }) => {
  const [weight, setWeight] = useState('')
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(null)
  const [isWeighInDay, setIsWeighInDay] = useState(false)
  const [weightSource, setWeightSource] = useState(null) // where the pre-filled value came from, or 'manual' once edited
  const isPrefilled = Boolean(weightSource && weightSource !== 'manual')
  const [prefill, setPrefill] = useState(null) // { weight, date, source } of the newest stored weigh-in

  // Only available on the challenge's weigh-in day while it is running
  useEffect(() => {
    setIsWeighInDay(isWeighInDayToday(challenge))
  }, [challenge])

  // Auto-fetch most recent weight when modal opens on weigh-in day
  useEffect(() => {
    if (isOpen && isWeighInDay && user?.sub) {
      fetchMostRecentWeight()
    }
  }, [isOpen, isWeighInDay, user?.sub])

  // Pre-fill with the newest stored weigh-in (manual, Google Health, WHOOP or Oura).
  // For server-synced sources, GET userdata first so today's data is pulled in.
  const fetchMostRecentWeight = async () => {
    setLoading(true)
    setError(null)
    setPrefill(null)
    const dataSource = user?.dataSource || 'google-fit'
    try {
      const apiUrl = getApiUrl()
      if (dataSource === 'google-fit') {
        await fetchWithAuth(`${apiUrl}/api/sync-google-fit/${user.sub}`).catch(() => {})
      } else {
        await fetchWithAuth(`${apiUrl}/api/user/userdata?googleId=${user.sub}`).catch(() => {})
      }
      const response = await fetchWithAuth(`${apiUrl}/api/user/latest-weight/${user.sub}`)
      const latest = response.ok ? await response.json() : null
      const value = latest?.weight > 0 ? latest.weight : user?.weight > 0 ? user.weight : null
      if (value) {
        setWeight(Number(value).toFixed(1))
        setWeightSource(latest?.source || 'history')
        setPrefill(latest?.weight > 0 ? latest : { weight: value, date: null, source: null })
      } else {
        setWeight('')
        setWeightSource(null)
        setError('No weight found yet. Enter your weight below.')
      }
    } catch (err) {
      console.error('Error fetching weight:', err)
      if (user?.weight > 0) {
        setWeight(user.weight.toFixed(1))
        setWeightSource('history')
      } else {
        setWeight('')
        setWeightSource(null)
        setError('Could not load your latest weight. Enter your weight below.')
      }
    } finally {
      setLoading(false)
    }
  }

  // Submit weight
  const handleSubmit = async () => {
    const weightValue = parseFloat(weight)
    
    if (!weight || isNaN(weightValue) || weightValue <= 0) {
      setError('Please enter a valid weight.')
      return
    }

    setSubmitting(true)
    setError(null)

    try {
      const apiUrl = getApiUrl()
      
      // Get the user's local date (not server date) to ensure correct date is used
      // Use local date components to avoid timezone issues
      const localDate = new Date();
      const year = localDate.getFullYear();
      const month = String(localDate.getMonth() + 1).padStart(2, '0');
      const day = String(localDate.getDate()).padStart(2, '0');
      const localDateStr = `${year}-${month}-${day}`;
      
      // Update participant weight
      const response = await fetchWithAuth(`${apiUrl}/api/challenge/${challenge._id}/participant/${user.sub}/weight`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          weight: weightValue,
          date: localDateStr // Send user's local date in YYYY-MM-DD format
        })
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: 'Failed to update weight' }))
        throw new Error(errorData.error || 'Failed to update weight')
      }

      const result = await response.json()
      console.log('✅ Weight updated successfully:', result)
      

      // Call the callback
      if (onWeightSubmitted) {
        onWeightSubmitted(weightValue)
      }
      if (result.notCounted) alert(result.notCounted)

      // Close the modal
      onClose()
    } catch (err) {
      console.error('Error submitting weight:', err)
      setError(err.message || 'Failed to submit weight. Please try again.')
    } finally {
      setSubmitting(false)
    }
  }

  // Only show modal on weigh-in days
  if (!isOpen || !isWeighInDay) return null

  const weightValid = weight.trim() && !isNaN(parseFloat(weight)) && parseFloat(weight) > 0
  const prefillDay = prefill?.date ? localYmd(new Date(prefill.date)) : null
  const loggedToday = prefill?.source === 'manual' && prefillDay === localYmd()
  const prefillFrom = WEIGHT_SOURCE_NAMES[prefill?.source] || 'your last weigh-in'
  const prefillOn = prefill?.date
    ? new Date(prefill.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    : null
  const edited = prefill && weightValid && Math.abs(parseFloat(weight) - prefill.weight) >= 0.05

  return (
    <Modal
      isOpen
      onClose={submitting ? undefined : onClose}
      title={loggedToday ? "Change today's weigh-in" : "Today's weigh-in"}
      icon="scale"
      footer={
        !loading && (
          <>
            <button onClick={onClose} className="btn btn-secondary" disabled={submitting}>
              Cancel
            </button>
            <button onClick={handleSubmit} disabled={!weightValid || submitting} className="btn btn-primary">
              <Icon name="check" className="h-4 w-4" />
              {submitting ? 'Saving...' : edited || !prefill ? 'Save weight' : 'Confirm weight'}
            </button>
          </>
        )
      }
    >
      {challenge && (
        <div className="callout callout-info mb-4">
          <Icon name="trophy" className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-semibold">{challenge.name}</p>
            {challenge.weighInDay && (
              <p className="opacity-90">
                Weekly weigh-in day: {challenge.weighInDay.charAt(0).toUpperCase() + challenge.weighInDay.slice(1)}
              </p>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8">
          <LoadingSpinner />
        </div>
      ) : (
        <div className="space-y-4">
          {prefill && (
            <div className={`callout ${loggedToday ? 'callout-success' : 'callout-info'}`}>
              <Icon name={loggedToday ? 'check-circle' : 'scale'} className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                {loggedToday ? (
                  <>
                    <p className="font-semibold">You logged {prefill.weight.toFixed(1)} lbs today</p>
                    <p className="opacity-90">Enter a new value to change it.</p>
                  </>
                ) : (
                  <>
                    <p className="font-semibold">
                      Latest weight: {prefill.weight.toFixed(1)} lbs
                      {prefill.source ? ` from ${prefillFrom}` : ''}
                      {prefillOn ? ` on ${prefillOn}` : ''}
                    </p>
                    <p className="opacity-90">
                      If it's wrong or from the wrong day, enter your correct weight. It replaces today's synced weight and counts for this weigh-in.
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          <div>
            <label className="label" htmlFor="weigh-in-weight">
              Your weight (lbs)
            </label>
            <input
              id="weigh-in-weight"
              type="number"
              inputMode="decimal"
              step="0.1"
              value={weight}
              onChange={(e) => {
                setWeight(e.target.value)
                if (isPrefilled) {
                  setWeightSource('manual')
                }
              }}
              placeholder="e.g. 154.5"
              className="input text-lg"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSubmit()
              }}
            />
            <p className="mt-1.5 text-sm text-ink-muted">
              {prefill ? 'Edit the number to correct it, or confirm it as is.' : 'Enter your current weight in pounds.'}
            </p>
            {user?.dataSource === 'oura' && <p className="mt-1.5 text-sm text-ink-muted">{OURA_WEIGHT_NOTE}</p>}
          </div>

          {error && (
            <div className="callout callout-danger" role="alert">
              <Icon name="alert-circle" className="mt-0.5 h-5 w-5 shrink-0" />
              <p>{error}</p>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

export default WeightInputModal
