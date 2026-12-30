import Icon from './Icon'

const OPTIONS = [
  { value: 'lose', title: 'Lose weight', icon: 'trending-down', text: 'Points for each percent you lose, counting up to 0.75% a week.' },
  { value: 'gain', title: 'Gain weight', icon: 'trending-up', text: 'Points for each percent you gain, counting up to 0.5% a week.' },
]

// A Participant's Weight Goal in a Points v2 Challenge. The limits are in the backend's
// config/scoringV2.js.
const WeightGoalPicker = ({ value, onChange }) => (
  <fieldset>
    <legend className="label">Your weight goal</legend>
    <div className="grid grid-cols-1 gap-2">
      {OPTIONS.map((opt) => {
        const selected = value === opt.value
        return (
          <label
            key={opt.value}
            className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors focus-within:ring-2 focus-within:ring-blue-500 ${
              selected ? 'border-blue-500 bg-brand-soft' : 'border-line hover:bg-surface-2'
            }`}
          >
            <input
              type="radio"
              name="weightGoal"
              value={opt.value}
              checked={selected}
              onChange={() => onChange(opt.value)}
              className="sr-only"
            />
            <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${selected ? 'bg-blue-600 text-white' : 'bg-surface-2 text-ink-muted'}`}>
              <Icon name={opt.icon} className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-ink">{opt.title}</span>
              <span className="block text-xs text-ink-muted">{opt.text}</span>
            </span>
          </label>
        )
      })}
    </div>
    <p className="mt-1.5 text-xs text-ink-muted">
      You can't change this after joining. Everyone in the challenge sees your goal and the percentage you lose or gain, never your weight.
    </p>
  </fieldset>
)

export default WeightGoalPicker
