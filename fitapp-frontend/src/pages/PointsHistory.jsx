import { useContext, useState } from 'react'
import { useParams } from 'react-router-dom'
import { UserContext } from '../context/UserContext'
import { usePointsHistory } from '../hooks/usePointsHistory'
import PageHeader from '../components/ui/PageHeader'
import Avatar from '../components/ui/Avatar'
import Icon from '../components/ui/Icon'
import StackedBarChart from '../components/ui/StackedBarChart'
import { isChallengeOver } from '../utils/challengeDays'
import { POINT_TYPES, formatPoints } from '../utils/pointTypes'

// Days arrive as 'YYYY-MM-DD'. Read and shown in UTC, so no timezone can shift them.
const formatDay = (ymd, options) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options })
const shortDay = (ymd) => formatDay(ymd, { month: 'short', day: 'numeric' })
const signed = (n) => (n < 0 ? `−${formatPoints(-n)}` : formatPoints(n))

const Swatch = ({ color }) => <span className="h-3 w-3 shrink-0 rounded" style={{ background: color }} aria-hidden="true" />

const VIEWS = [
  { v: 'week', label: 'Week' },
  { v: 'all', label: 'Whole challenge' },
]

// The points in the selected bar, by type.
const Selection = ({ title, item }) => {
  const earned = POINT_TYPES.filter(({ key }) => item.points[key])
  return (
    <div className="mt-4 rounded-xl bg-surface-2 p-3" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-ink">{title}</span>
        {item.provisional && <span className="chip chip-warning">Provisional</span>}
        <span className="ml-auto font-bold tabular-nums text-ink">{signed(item.total)} {item.total === 1 ? 'point' : 'points'}</span>
      </div>
      {earned.length > 0 && (
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {earned.map(({ key, label, color }) => (
            <div key={key} className="flex items-center gap-2">
              <Swatch color={color} />
              <dt className="flex-1 text-ink-muted">{label}</dt>
              <dd className="font-semibold tabular-nums text-ink">{signed(item.points[key])}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.noStepData && <p className="mt-2 text-xs text-ink-muted">No step data{item.provisional ? ' yet' : ''}</p>}
      {item.provisional && <p className="mt-2 text-xs text-ink-muted">These points can still change as data syncs.</p>}
    </div>
  )
}

const History = ({ weeks, over }) => {
  // The newest week that has begun: the current one, or the last one of a finished Challenge.
  const newestWeek = weeks.filter((w) => !w.future).length - 1
  const newestDay = (week) => week.days.filter((d) => !d.future).length - 1
  const today = over ? null : weeks[newestWeek].days[newestDay(weeks[newestWeek])].date

  const [view, setView] = useState('week')
  const [pickedWeek, setPickedWeek] = useState(null) // null: the newest
  const [pickedDate, setPickedDate] = useState(null) // null: the newest day of the week
  const weekIndex = pickedWeek ?? newestWeek
  const week = weeks[weekIndex]
  const goToWeek = (i) => {
    setPickedWeek(i === newestWeek ? null : i)
    setPickedDate(null)
  }

  const byWeek = view === 'all'
  const items = byWeek ? weeks : week.days
  const dateIndex = week.days.findIndex((d) => d.date === pickedDate)
  const selected = byWeek ? weekIndex : dateIndex >= 0 ? dateIndex : newestDay(week)
  const weekTitle = (w, i) => `Week ${i + 1}, ${shortDay(w.startDate)} – ${shortDay(w.endDate)}`
  const dayTitle = (d) => (d.date === today ? 'Today' : formatDay(d.date, { weekday: 'long', month: 'short', day: 'numeric' }))
  const title = byWeek ? weekTitle : dayTitle
  const labelEvery = Math.ceil(weeks.length / 8)

  const bars = items.map((item, i) => ({
    key: item.date || item.startDate,
    values: item.future ? null : item.points,
    noData: item.noStepData,
    disabled: item.future,
    isToday: byWeek ? !over && i === newestWeek : item.date === today,
    isSelected: i === selected,
    topLabel: byWeek ? i + 1 : Number(item.date.slice(8)),
    bottomLabel: byWeek ? 'week' : formatDay(item.date, { weekday: 'short' }),
    showLabel: !byWeek || i % labelEvery === 0,
    ariaLabel: `${title(item, i)}: ${item.future ? 'still to come' : `${signed(item.total)} points${item.noStepData ? ', no step data' : ''}${item.provisional ? ', provisional' : ''}`}`,
  }))

  return (
    <section className="card card-pad min-w-0 lg:col-span-2" aria-labelledby="points-chart-title">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="points-chart-title" className="card-title">{byWeek ? 'Points per week' : 'Points per day'}</h2>
          <p className="card-subtitle">{byWeek ? `${weeks.length} ${weeks.length === 1 ? 'week' : 'weeks'}` : `Week ${weekIndex + 1} of ${weeks.length}`}</p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="flex rounded-xl bg-surface-2 p-1" role="group" aria-label="Range">
            {VIEWS.map(({ v, label }) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${view === v ? 'bg-surface text-ink shadow-card' : 'text-ink-muted hover:text-ink'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {!byWeek && (
            <div className="flex flex-1 items-center justify-between rounded-xl bg-surface-2 p-1 sm:flex-none">
              <button
                type="button"
                onClick={() => goToWeek(weekIndex - 1)}
                disabled={weekIndex === 0}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                aria-label="Previous week"
              >
                <Icon name="chevron-left" className="h-4 w-4" />
              </button>
              <span className="whitespace-nowrap px-2 py-1 text-xs font-semibold text-ink">
                {shortDay(week.startDate)} – {shortDay(week.endDate)}
              </span>
              <button
                type="button"
                onClick={() => goToWeek(weekIndex + 1)}
                disabled={weekIndex >= newestWeek}
                className="rounded-lg p-1.5 text-ink-muted hover:bg-surface hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                aria-label="Next week"
              >
                <Icon name="chevron-right" className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
      </div>

      <StackedBarChart
        bars={bars}
        series={POINT_TYPES}
        label={byWeek ? 'Points per week by type' : 'Points per day by type'}
        onSelect={(i) => (byWeek ? goToWeek(i) : setPickedDate(items[i].date))}
      />
      <Selection title={title(items[selected], selected)} item={items[selected]} />
    </section>
  )
}

const Notice = ({ children }) => (
  <div className="callout callout-info lg:col-span-2">
    <Icon name="info" className="mt-0.5 h-5 w-5 shrink-0" />
    <p>{children}</p>
  </div>
)

/**
 * Points History: a Participant's points in one Points v2 Challenge, by day and type.
 * The bars always add up to their score.
 */
const PointsHistory = () => {
  const { challengeId, userId } = useParams()
  const { user } = useContext(UserContext)
  const { data, error, refetch } = usePointsHistory(challengeId, userId)

  if (!data) {
    return (
      <>
        <PageHeader title="Points history" back />
        <div className="page">
          {error ? (
            <div className="card card-pad flex flex-col items-center py-10 text-center" role="alert">
              <p className="text-sm text-ink-muted">Couldn't load the points history.</p>
              <button type="button" onClick={() => refetch()} className="btn btn-secondary mt-4">Try again</button>
            </div>
          ) : (
            <div className="grid gap-4" aria-busy="true">
              <div className="skeleton h-20" />
              <div className="skeleton h-80" />
            </div>
          )}
        </div>
      </>
    )
  }

  const { challenge, participant, points, totals, available, weeks } = data
  const started = weeks.some((w) => !w.future)
  const over = isChallengeOver(challenge)

  return (
    <>
      <PageHeader title="Points history" subtitle={challenge.name} back />
      <div className="page">
        <div className="grid gap-4 lg:grid-cols-3 lg:items-start [&>*]:min-w-0">
          <section className="card card-pad flex items-center gap-3 lg:col-span-3">
            <Avatar src={participant.picture} name={participant.name} size="md" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="truncate font-semibold text-ink">{participant.name}</h2>
                {participant.userId === user?.sub && <span className="chip chip-brand">You</span>}
              </div>
              <p className="text-xs text-ink-muted">
                Rank {participant.rank} · Weight goal: {participant.weightGoal === 'gain' ? 'gain' : 'lose'}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-2xl font-bold tabular-nums text-ink">{formatPoints(points)}</div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-ink-subtle">pts</div>
            </div>
          </section>

          {!available ? (
            <Notice>The day-by-day history is unavailable, because the data behind it has changed since the scores became final. The final totals still stand.</Notice>
          ) : !started ? (
            <Notice>This challenge starts on {formatDay(challenge.startDate, { weekday: 'long', month: 'long', day: 'numeric' })}. Points will show up here from then on.</Notice>
          ) : (
            <History key={`${challengeId}/${userId}`} weeks={weeks} over={over} />
          )}

          <section className="card card-pad" aria-labelledby="points-totals-title">
            <h2 id="points-totals-title" className="card-title mb-3">Challenge totals</h2>
            <dl className="space-y-1.5 text-sm">
              {POINT_TYPES.map(({ key, label, color }) => (
                <div key={key} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5">
                  <Swatch color={color} />
                  <dt className="flex-1 text-ink-muted">{label}</dt>
                  <dd className="font-semibold tabular-nums text-ink">{formatPoints(totals[key])}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </div>
    </>
  )
}

export default PointsHistory
