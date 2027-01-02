import { useId, useState, useContext, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { UserContext } from '../context/UserContext'
import PageHeader from '../components/ui/PageHeader'
import Icon from '../components/ui/Icon'
import Button from '../components/ui/Button'
import DeleteSourceDataModal from '../components/DeleteSourceDataModal'
import OuraConsentModal from '../components/OuraConsentModal'
import AgeModal from '../components/AgeModal'
import { forgetDeletedSource } from '../utils/healthCopies'
import { getDataSourceStatus, updateDataSource, startGoogleHealthConnect, startWhoopConnect, startOuraConnect, disconnectSource, updateMaxHeartRate } from '../utils/apiService'
import { availableSources, OURA_DAY_NOTE, OURA_MEMBERSHIP_NOTE, OURA_WEIGHT_NOTE, OURA_WORKOUT_NOTE } from '../utils/dataSources'

const GOOGLE_HEALTH_ERRORS = {
  ACCOUNT_NOT_LINKED: 'Your Fitbit login has not been moved to a Google account yet. Move it in the Fitbit app, then connect again.',
  scopes: 'Please allow both activity and body measurement access, then try again.',
  expired: 'The connection took too long. Please try again.',
  access_denied: 'Google Health access was not granted.',
  disabled: 'Google Health is not available yet.',
  locked: 'Your data source is locked for a Points v2 challenge you joined, so Google Health cannot become your source until its result is official.',
}

const SOURCE_LABELS = { 'google-health': 'Google Health', 'google-fit': 'Google Fit', fitbit: 'Fitbit', whoop: 'WHOOP', oura: 'Oura', none: 'No source' }

const WHOOP_ERRORS = {
  scopes: 'Please allow access to cycles, workouts, body measurements and profile, then try again.',
  expired: 'The connection took too long. Please try again.',
  access_denied: 'WHOOP access was not granted.',
  locked: 'Your data source is locked for a Points v2 challenge you joined, so WHOOP cannot become your source until its result is official.',
  disabled: 'WHOOP is not available yet.',
}

const OURA_PERMISSIONS = { personal: 'personal info', daily: 'daily activity', workout: 'workouts', heartrate: 'heart rate' }

// `missing`: the permissions the server names, separated by commas
const ouraError = (reason, missing) => {
  const names = (missing || '').split(',').map((p) => OURA_PERMISSIONS[p]).filter(Boolean).join(', ') || 'some data'
  const messages = {
    scopes: `Oura wasn't connected, because FitApp has no permission for: ${names}. Connect again and allow all four permissions.`,
    refused: `Oura wasn't connected, because it refused access to: ${names}. Oura doesn't say why. Either that permission was switched off, or your Oura Membership isn't active. Check both, then connect again.`,
    membership: 'Oura wasn\'t connected, because it needs an active Oura Membership to share your data. Check your Membership in the Oura app, then connect again.',
    temporary: 'Oura couldn\'t be reached or gave an unexpected answer, so it wasn\'t connected. Please try again later.',
    expired: 'The connection took too long. Please try again.',
    access_denied: 'Oura access was not granted, so nothing was connected.',
    locked: 'Your data source is locked for a Points v2 challenge you joined, so Oura cannot become your source until its result is official.',
    disabled: 'Oura is not available yet.',
  }
  return `${messages[reason] || 'Oura could not be connected. Please try again.'} Your data source hasn't changed.`
}

const DeleteDataRow = ({ isLoading, connected, onDelete }) => (
  <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-4 sm:px-5">
    <p className="text-xs text-ink-muted">
      {connected
        ? 'Disconnecting only stops syncing: FitApp keeps your data. You can also delete it.'
        : 'FitApp may still have data or a connection from this source. You can delete it.'}
    </p>
    <button onClick={onDelete} disabled={isLoading} className="btn btn-sm btn-ghost shrink-0 text-red-600 hover:text-red-700">
      <Icon name="trash" className="h-4 w-4" />
      Delete my data
    </button>
  </div>
)

// `when`: what this source uses the number for
const MaxHeartRateField = ({ when, value, defaultValue, lockedBy, onChange, onSave, isLoading }) => {
  const id = useId() // more than one source can show this
  return (
    <div className="border-t border-line px-4 py-4 sm:px-5">
      <label htmlFor={id} className="label mb-0">
        Max heart rate
      </label>
      <p className="mt-1 text-xs text-ink-muted">
        {when} Leave blank to use {defaultValue} bpm. A rough guide is 220 minus your age.
        {lockedBy
          ? ` You can't change it until the result of "${lockedBy}" is official.`
          : ' Once set, it can\'t change during a Points v2 challenge.'}
      </p>
      <div className="mt-3 flex items-center gap-2">
        <div className="relative w-32">
          <input
            id={id}
            type="number"
            inputMode="numeric"
            min="120"
            max="230"
            placeholder={String(defaultValue)}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            disabled={Boolean(lockedBy)}
            className="input pr-12"
          />
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-ink-muted">bpm</span>
        </div>
        <button onClick={onSave} disabled={isLoading || Boolean(lockedBy)} className="btn btn-secondary ml-auto">
          Save
        </button>
      </div>
    </div>
  )
}

// One card per selectable source (WHOOP, Google Health, Oura)
const SourceCard = ({ id, name, icon, connected, onConnect, onDisconnect, connectLabel, blurb, activeText, highlight, children, dataSource, isLoading, onSwitch, onDelete }) => {
  const active = dataSource === id
  return (
    <section
      className={`card overflow-hidden ${highlight ? 'ring-2 ring-blue-400' : ''} ${active ? 'border-blue-300' : ''}`}
      aria-labelledby={`src-${id}`}
    >
      <div className="flex items-center gap-3 p-4 sm:p-5">
        <span
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
            active ? 'bg-gradient-to-br from-blue-500 to-blue-800 text-white' : 'bg-surface-2 text-ink-muted'
          }`}
        >
          <Icon name={icon} className="h-6 w-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`src-${id}`} className="font-semibold text-ink">{name}</h3>
          <p className="flex items-center gap-1.5 text-sm text-ink-muted">
            <span className={`h-2 w-2 rounded-full ${connected ? 'bg-teal-500' : 'bg-surface-3'}`} aria-hidden="true" />
            {connected ? 'Connected' : 'Not connected'}
          </p>
        </div>
        {active && <span className="chip chip-brand">Active</span>}
        {!active && connected && (
          <button onClick={() => onSwitch(id)} disabled={isLoading} className="btn btn-sm btn-secondary">
            Switch
          </button>
        )}
      </div>
      <div className="border-t border-line px-4 py-4 sm:px-5">
        {!connected ? (
          <>
            <Button onClick={onConnect} disabled={isLoading} variant="primary" className="w-full">
              <Icon name="link" className="h-4 w-4" />
              {connectLabel}
            </Button>
            <p className="mt-2 text-center text-xs text-ink-muted">{blurb}</p>
          </>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-ink-muted">{active ? activeText : 'Connected but not in use'}</p>
            <button onClick={onDisconnect} disabled={isLoading} className="btn btn-sm btn-ghost text-red-600 hover:text-red-700">
              <Icon name="unlink" className="h-4 w-4" />
              Disconnect
            </button>
          </div>
        )}
      </div>
      {children}
      {onDelete && <DeleteDataRow isLoading={isLoading} connected={connected} onDelete={onDelete} />}
    </section>
  )
}


const DataSourceSettings = () => {
  const { user, setUser } = useContext(UserContext)
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  
  const [dataSource, setDataSource] = useState('google-fit')
  const [googleFitConnected, setGoogleFitConnected] = useState(false)
  const [googleFitDeleted, setGoogleFitDeleted] = useState(false)
  const [fitbitConnected, setFitbitConnected] = useState(false)
  const [googleHealthEnabled, setGoogleHealthEnabled] = useState(false)
  const [googleHealthConnected, setGoogleHealthConnected] = useState(false)
  const [sourceLocks, setSourceLocks] = useState([])
  const [sourcesWithData, setSourcesWithData] = useState([])
  const [deletingSource, setDeletingSource] = useState(null)
  const [whoopEnabled, setWhoopEnabled] = useState(false)
  const [whoopConnected, setWhoopConnected] = useState(false)
  const [ouraEnabled, setOuraEnabled] = useState(false)
  const [ouraConnected, setOuraConnected] = useState(false)
  const [ouraMembershipLapsed, setOuraMembershipLapsed] = useState(false)
  const [needsReconnect, setNeedsReconnect] = useState(false)
  const [askingOuraConsent, setAskingOuraConsent] = useState(false)
  const [askingAgeFor, setAskingAgeFor] = useState(null) // the source being connected
  const [maxHeartRate, setMaxHeartRate] = useState('') // as typed
  const [savedMaxHeartRate, setSavedMaxHeartRate] = useState(null)
  const [maxHeartRateLockedBy, setMaxHeartRateLockedBy] = useState(null)
  const [defaultMaxHeartRate, setDefaultMaxHeartRate] = useState(185)
  const [isLoading, setIsLoading] = useState(false)
  const [isLoadingStatus, setIsLoadingStatus] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  // Check for success/error messages from OAuth callback
  useEffect(() => {
    const successMsg = searchParams.get('success')
    const errorMsg = searchParams.get('error')
    const googleHealthResult = searchParams.get('googleHealth')
    const whoopResult = searchParams.get('whoop')
    const ouraResult = searchParams.get('oura')

    if (googleHealthResult === 'connected') {
      setSuccess('Google Health connected. Your last 30 days are being imported.')
      loadDataSourceStatus()
      navigate('/data-source-settings', { replace: true })
    } else if (googleHealthResult === 'error') {
      const reason = searchParams.get('reason') || ''
      setError(GOOGLE_HEALTH_ERRORS[reason] || `Could not connect Google Health (${reason || 'unknown error'}).`)
      navigate('/data-source-settings', { replace: true })
    } else if (whoopResult === 'connected') {
      setSuccess('WHOOP connected. Your last 30 days are being imported.')
      loadDataSourceStatus()
      navigate('/data-source-settings', { replace: true })
    } else if (whoopResult === 'error') {
      const reason = searchParams.get('reason') || ''
      setError(WHOOP_ERRORS[reason] || `Could not connect WHOOP (${reason || 'unknown error'}).`)
      navigate('/data-source-settings', { replace: true })
    } else if (ouraResult === 'connected') {
      setSuccess('Oura connected. Your last 30 days are being imported.')
      loadDataSourceStatus()
      navigate('/data-source-settings', { replace: true })
    } else if (ouraResult === 'error') {
      setError(ouraError(searchParams.get('reason'), searchParams.get('missing')))
      navigate('/data-source-settings', { replace: true })
    } else if (successMsg === 'fitbit_connected') {
      setSuccess('Fitbit connected successfully!')
      // Refresh status
      loadDataSourceStatus()
      // Clear URL params
      navigate('/data-source-settings', { replace: true })
    } else if (errorMsg) {
      setError(decodeURIComponent(errorMsg))
      // Clear URL params
      navigate('/data-source-settings', { replace: true })
    }
  }, [searchParams, navigate])

  // Load data source status on mount
  useEffect(() => {
    if (user?.sub) {
      loadDataSourceStatus()
    }
  }, [user?.sub])

  const loadDataSourceStatus = async () => {
    if (!user?.sub) return
    
    setIsLoadingStatus(true) // leaves the error alone: it may be why the last connection failed
    
    try {
      const status = await getDataSourceStatus(user.sub)
      setDataSource(status.dataSource || 'google-fit')
      // The rest of the app syncs by this: a new connection must reach it too.
      setUser((prev) => (prev && status.dataSource && prev.dataSource !== status.dataSource ? { ...prev, dataSource: status.dataSource } : prev))
      setGoogleFitConnected(status.googleFitConnected || false)
      setGoogleFitDeleted(status.googleFitDeleted || false)
      setFitbitConnected(status.fitbitConnected || false)
      setGoogleHealthEnabled(status.googleHealthEnabled || false)
      setGoogleHealthConnected(status.googleHealthConnected || false)
      setSourceLocks(status.sourceLocks || [])
      setSourcesWithData(status.sourcesWithData || [])
      setWhoopEnabled(status.whoopEnabled || false)
      setWhoopConnected(status.whoopConnected || false)
      setOuraEnabled(status.ouraEnabled || false)
      setOuraConnected(status.ouraConnected || false)
      setOuraMembershipLapsed(status.ouraMembershipLapsed || false)
      setNeedsReconnect(status.needsReconnect || false)
      setMaxHeartRate(status.maxHeartRate ? String(status.maxHeartRate) : '')
      setSavedMaxHeartRate(status.maxHeartRate || null)
      setMaxHeartRateLockedBy(status.maxHeartRateLockedBy || null)
      if (status.defaultMaxHeartRate) setDefaultMaxHeartRate(status.defaultMaxHeartRate)
    } catch (err) {
      console.error('Failed to load data source status:', err)
      setError('Failed to load data source status')
    } finally {
      setIsLoadingStatus(false)
    }
  }

  const handleDataSourceChange = async (newDataSource) => {
    if (!user?.sub) return
    
    // Don't allow switching if already selected
    if (newDataSource === dataSource) return
    
    setIsLoading(true)
    setError('')
    setSuccess('')
    
    try {
      await updateDataSource(user.sub, newDataSource)
      setDataSource(newDataSource)
      setSuccess(`Data source switched to ${getDataSourceDisplayName(newDataSource)}`)
      
      // Update user context if available
      if (user) {
        // The user context will be updated on next data fetch
      }
    } catch (err) {
      console.error('Failed to update data source:', err)
      setError(err.message || 'Failed to update data source')
    } finally {
      setIsLoading(false)
    }
  }

  const handleConnectGoogleHealth = async () => {
    setIsLoading(true)
    setError('')
    try {
      await startGoogleHealthConnect()
    } catch (err) {
      setError(err.message || 'Could not start the Google Health connection')
      setIsLoading(false)
    }
  }

  const handleDisconnect = async (source) => {
    const name = SOURCE_LABELS[source]
    setIsLoading(true)
    setError('')
    try {
      let result
      try {
        result = await disconnectSource(source)
      } catch (err) {
        if (!err.locked || !window.confirm(`${err.message}\n\nDisconnect anyway?`)) throw err
        result = await disconnectSource(source, { confirm: true })
      }
      const setConnected = { 'google-health': setGoogleHealthConnected, whoop: setWhoopConnected, oura: setOuraConnected }[source]
      setConnected(false)
      if (source === 'oura') setOuraMembershipLapsed(false)
      setDataSource(result.dataSource || 'none')
      setSuccess(source === 'oura'
        ? 'Oura disconnected. If FitApp is still listed in your Oura account, you can remove it there.'
        : `${name} disconnected`)
    } catch (err) {
      setError(err.message || `Could not disconnect ${name}`)
    } finally {
      setIsLoading(false)
    }
  }

  const handleConnectWhoop = async () => {
    setIsLoading(true)
    setError('')
    try {
      await startWhoopConnect()
    } catch (err) {
      setError(err.message || 'Could not start the WHOOP connection')
      setIsLoading(false)
    }
  }

  const handleConnectOura = async () => {
    setIsLoading(true)
    setError('')
    try {
      await startOuraConnect()
    } catch (err) {
      setAskingOuraConsent(false)
      setError(err.message || 'Could not start the Oura connection')
      setIsLoading(false)
    }
  }

  // Every connection starts here. The age comes first, unless a max heart rate is already set.
  const connect = (source) => {
    setError('')
    setSuccess('')
    if (savedMaxHeartRate) continueConnecting(source)
    else setAskingAgeFor(source)
  }

  const continueConnecting = (source) => {
    setAskingAgeFor(null)
    if (source === 'oura') setAskingOuraConsent(true)
    else if (source === 'whoop') handleConnectWhoop()
    else handleConnectGoogleHealth()
  }

  // Throws if it can't be saved: AgeModal shows why.
  const handleAgeMaxHeartRate = async (value) => {
    const result = await updateMaxHeartRate(value)
    setMaxHeartRate(String(result.maxHeartRate))
    setSavedMaxHeartRate(result.maxHeartRate)
    continueConnecting(askingAgeFor)
  }

  const askToDelete = (source) => (sourcesWithData.includes(source)
    ? () => { setError(''); setSuccess(''); setDeletingSource(source) }
    : undefined)

  const handleDeleted = async ({ dataSource: newSource, steps, weight, lastSync }) => {
    const name = SOURCE_LABELS[deletingSource]
    // Google has one permission for both, so FitApp doesn't end it while the other is in use.
    const usedByOther = (deletingSource === 'google-fit' && googleHealthConnected && 'Google Health')
      || (deletingSource === 'google-health' && dataSource === 'google-fit' && googleFitConnected && 'Google Fit')
    const account = {
      fitbit: '',
      'google-fit': ' If FitApp is still listed in your Google account, you can remove it there.',
      'google-health': ' If FitApp is still listed in your Google account, you can remove it there.',
    }[deletingSource] ?? ` If FitApp is still listed in your ${name} account, you can remove it there.`
    forgetDeletedSource(deletingSource)
    setDeletingSource(null)
    setUser((prev) => (prev ? { ...prev, dataSource: newSource, steps, weight, lastSync } : prev))
    await loadDataSourceStatus()
    setSuccess(`Your ${name} data was deleted.${usedByOther ? ` FitApp stays listed in your Google account, because ${usedByOther} needs it.` : account}`)
    queryClient.invalidateQueries() // steps, weights and leaderboards on other screens
  }

  // Data from a source that is switched off on this server
  const otherSources = sourcesWithData.filter((s) => !{ whoop: whoopEnabled, oura: ouraEnabled, 'google-health': googleHealthEnabled }[s])

  const handleSaveMaxHeartRate = async () => {
    setIsLoading(true)
    setError('')
    setSuccess('')
    try {
      const result = await updateMaxHeartRate(maxHeartRate.trim() === '' ? null : Number(maxHeartRate))
      await loadDataSourceStatus() // a first value may be fixed straight away
      setSuccess(result.maxHeartRate ? `Max heart rate set to ${result.maxHeartRate}` : `Max heart rate reset to the default (${result.defaultMaxHeartRate})`)
    } catch (err) {
      setError(err.message)
    } finally {
      setIsLoading(false)
    }
  }

  const maxHeartRateProps = { value: maxHeartRate, defaultValue: defaultMaxHeartRate, lockedBy: maxHeartRateLockedBy, onChange: setMaxHeartRate, onSave: handleSaveMaxHeartRate, isLoading }
  const sourceChoices = availableSources({ googleHealthEnabled, whoopEnabled, ouraEnabled }) || 'a new source'

  const handleBack = () => {
    navigate('/settings')
  }

  const getDataSourceDisplayName = (source) => {
    if (source === 'fitbit') return 'Fitbit'
    if (source === 'google-health') return 'Google Health'
    if (source === 'whoop') return 'WHOOP'
    if (source === 'oura') return 'Oura'
    return 'Google Fit'
  }

  return (
    <>
      <PageHeader title="Data source" subtitle="Where your steps and workouts come from" back={handleBack} />

      <div className="page-narrow">
        {isLoadingStatus ? (
          <div className="space-y-4" aria-busy="true">
            <div className="skeleton h-36" />
            <div className="skeleton h-36" />
          </div>
        ) : (
          <div className="space-y-4">
            {error && (
              <div className="callout callout-danger" role="alert">
                <Icon name="alert-circle" className="mt-0.5 h-5 w-5 shrink-0" />
                <p>{error}</p>
              </div>
            )}
            {success && (
              <div className="callout callout-success" role="status">
                <Icon name="check-circle" className="mt-0.5 h-5 w-5 shrink-0" />
                <p>{success}</p>
              </div>
            )}

            {sourceLocks.length > 0 && (
              <div className="callout callout-info">
                <Icon name="lock" className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">
                    Locked source: {SOURCE_LABELS[sourceLocks[0].lockedSource] || sourceLocks[0].lockedSource}
                  </p>
                  <p className="opacity-90">
                    You joined {sourceLocks.length === 1 ? `"${sourceLocks[0].challengeName}"` : `${sourceLocks.length} Points v2 challenges`}, which{' '}
                    {sourceLocks.length === 1 ? 'uses' : 'use'} the source you had when you joined until {sourceLocks.length === 1 ? 'its result is' : 'their results are'} official, 48 hours after the last day. Leaving a challenge doesn't end this.
                  </p>
                  {sourceLocks.every((l) => ['google-fit', 'fitbit', 'none'].includes(l.lockedSource)) && (
                    <p className="mt-1 opacity-90">
                      You can move once to {sourceChoices}. After that you're locked to it. Past days keep their steps.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Legacy and missing sources: Google Fit and Fitbit can no longer be chosen */}
            {dataSource === 'google-fit' && (
              <div className="callout callout-warning">
                <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">You're on Google Fit</p>
                  <p className="opacity-90">
                    {googleFitDeleted
                      ? `You deleted your Google Fit data, so it no longer syncs. Connect ${sourceChoices} to sync your steps again.`
                      : `Google Fit shuts down at the end of 2026. Your steps keep syncing until you switch, but once you connect ${sourceChoices} you can't switch back.`}
                  </p>
                </div>
              </div>
            )}
            {dataSource === 'fitbit' && (
              <div className="callout callout-warning">
                <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">Fitbit is no longer syncing</p>
                  <p className="opacity-90">
                    Fitbit shut down its old connection on October 30, 2026. Connect {sourceChoices} to sync your steps again.
                  </p>
                </div>
              </div>
            )}
            {dataSource === 'none' && (
              <div className="callout callout-info">
                <Icon name="link" className="mt-0.5 h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">Connect a data source</p>
                  <p className="opacity-90">Connect {sourceChoices} to start syncing your steps.</p>
                </div>
              </div>
            )}
            {!googleHealthEnabled && !whoopEnabled && !ouraEnabled && (
              <div className="card card-pad text-center text-sm text-ink-muted">New data sources are coming soon.</div>
            )}

            {whoopEnabled && (
              <SourceCard
                dataSource={dataSource}
                isLoading={isLoading}
                onSwitch={handleDataSourceChange}
                id="whoop"
                name="WHOOP"
                icon="watch"
                connected={whoopConnected}
                onConnect={() => connect('whoop')}
                onDisconnect={() => handleDisconnect('whoop')}
                onDelete={askToDelete('whoop')}
                connectLabel="Connect WHOOP"
                blurb="Syncs steps, workouts (with heart-rate zones) and the body weight in your WHOOP profile. Sleep and recovery are not read."
                activeText="Your steps and workouts sync from WHOOP"
              >
                {whoopConnected && (
                  <MaxHeartRateField {...maxHeartRateProps} when="WHOOP works out its own heart-rate zones, so this is only used if you switch to another source." />
                )}
              </SourceCard>
            )}

            {/* Google Health replaces the Fitbit Web API and, later, Google Fit */}
            {googleHealthEnabled && (
              <SourceCard
                dataSource={dataSource}
                isLoading={isLoading}
                onSwitch={handleDataSourceChange}
                id="google-health"
                name="Google Health"
                icon="heart-pulse"
                connected={googleHealthConnected}
                onConnect={() => connect('google-health')}
                onDisconnect={() => handleDisconnect('google-health')}
                onDelete={askToDelete('google-health')}
                connectLabel="Connect Google Health"
                blurb="Syncs steps, workouts and weight from Fitbit devices and the Google Health app. Fitbit users: use this to reconnect."
                activeText="Your steps, workouts and weight sync from Google Health"
                highlight={dataSource === 'fitbit'}
              >
                {googleHealthConnected && (
                  <MaxHeartRateField {...maxHeartRateProps} when="Used to work out your Effort when your workouts don't include heart-rate zones." />
                )}
              </SourceCard>
            )}

            {ouraEnabled && (
              <SourceCard
                dataSource={dataSource}
                isLoading={isLoading}
                onSwitch={handleDataSourceChange}
                id="oura"
                name="Oura"
                icon="activity"
                connected={ouraConnected}
                onConnect={() => connect('oura')}
                onDisconnect={() => handleDisconnect('oura')}
                onDelete={askToDelete('oura')}
                connectLabel="Connect Oura"
                blurb="Syncs your daily steps, workouts and the weight in your Oura profile. Needs an active Oura Membership. Sleep is not read."
                activeText="Your steps, workouts and weight sync from Oura"
              >
                {dataSource === 'oura' && ouraConnected && (ouraMembershipLapsed || needsReconnect) && (
                  <div className="border-t border-line px-4 py-4 sm:px-5">
                    <div className="callout callout-warning" role="status">
                      <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0" />
                      {ouraMembershipLapsed ? (
                        <p>{OURA_MEMBERSHIP_NOTE}</p>
                      ) : (
                        <div>
                          <p>Your Oura connection stopped working. Reconnect, and allow all four permissions, to keep your steps, workouts and weight syncing.</p>
                          <button onClick={() => connect('oura')} disabled={isLoading} className="btn btn-sm btn-primary mt-3">
                            Reconnect Oura
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {ouraConnected && (
                  <MaxHeartRateField {...maxHeartRateProps} when="Used to work out your Effort from your heart rate during workouts." />
                )}
                <div className="space-y-2 border-t border-line px-4 py-4 text-xs text-ink-muted sm:px-5">
                  <p>{OURA_WORKOUT_NOTE}</p>
                  <p>{OURA_WEIGHT_NOTE}</p>
                  <p>{OURA_DAY_NOTE}</p>
                </div>
              </SourceCard>
            )}

            {otherSources.map((source) => (
              <section key={source} className="card overflow-hidden" aria-labelledby={`data-${source}`}>
                <h3 id={`data-${source}`} className="p-4 font-semibold text-ink sm:p-5">{SOURCE_LABELS[source]}</h3>
                <DeleteDataRow isLoading={isLoading} connected={false} onDelete={askToDelete(source)} />
              </section>
            ))}

            <div className="callout border-line bg-surface-2 text-ink-muted">
              <Icon name="info" className="mt-0.5 h-5 w-5 shrink-0" />
              <p>You can use one data source at a time. Weigh-ins are logged in FitApp. Sleep is never read.</p>
            </div>
          </div>
        )}
      </div>

      {askingAgeFor && (
        <AgeModal
          source={askingAgeFor}
          name={SOURCE_LABELS[askingAgeFor]}
          defaultMaxHeartRate={defaultMaxHeartRate}
          onClose={() => setAskingAgeFor(null)}
          onSave={handleAgeMaxHeartRate}
          onSkip={() => continueConnecting(askingAgeFor)}
        />
      )}

      {askingOuraConsent && (
        <OuraConsentModal onClose={() => setAskingOuraConsent(false)} onAgree={handleConnectOura} isLoading={isLoading} />
      )}

      {deletingSource && (
        <DeleteSourceDataModal
          source={deletingSource}
          name={SOURCE_LABELS[deletingSource]}
          onClose={() => setDeletingSource(null)}
          onDeleted={handleDeleted}
        />
      )}
    </>
  )
}

export default DataSourceSettings
