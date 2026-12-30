import Modal from './ui/Modal'
import Button from './ui/Button'
import { OURA_DAY_NOTE } from '../utils/dataSources'

// Shown before every trip to Oura. The server doesn't start a connection without this
// agreement, and saves its date. If the text changes what people agree to, those who
// agreed before have to be asked again.
const OuraConsentModal = ({ onClose, onAgree, isLoading }) => (
  <Modal
    isOpen
    onClose={onClose}
    dismissable={!isLoading}
    title="Before you connect Oura"
    icon="users"
    footer={
      <>
        <Button variant="secondary" onClick={onClose} disabled={isLoading}>Cancel</Button>
        <Button onClick={onAgree} disabled={isLoading}>{isLoading ? 'Opening Oura…' : 'Agree and continue to Oura'}</Button>
      </>
    }
  >
    <div className="space-y-4 text-sm text-ink">
      <div>
        <p className="font-semibold">Everyone in your challenges, also ones you join later, will see:</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
          <li>Your steps</li>
          <li>Your weight-loss percentage, or your weight-gain percentage if you choose to gain weight, never your weight</li>
          <li>Your points and rank</li>
        </ul>
        <p className="mt-1 text-ink-muted">They see these on the leaderboard and in the challenge chat.</p>
      </div>
      <div>
        <p className="font-semibold">What FitApp asks Oura for</p>
        <p className="mt-1 text-ink-muted">
          Four permissions: personal info, daily activity, workouts and heart rate. FitApp needs all four to connect. It never reads your
          sleep, and doesn't keep your age, sex, height, email or heart-rate readings.
        </p>
      </div>
      <p className="text-ink-muted">{OURA_DAY_NOTE}</p>
      <p className="text-ink-muted">
        You can change your mind at any time. Disconnect Oura here in Data Source Settings, or remove FitApp in your Oura account: that stops
        the syncing, and FitApp keeps the data it already has. Or choose "Delete my data" here to also delete your Oura data and this agreement.
        If a challenge still uses the data, leave that challenge first or wait for its Official Result.
      </p>
      <p>By continuing, you agree that FitApp shows this to the other participants.</p>
    </div>
  </Modal>
)

export default OuraConsentModal
