import Modal from './ui/Modal'
import Button from './ui/Button'

// Shown before going to Oura: the User agrees to what other Participants will see.
const OuraConsentModal = ({ isLoading, onClose, onAgree }) => (
  <Modal
    isOpen
    onClose={onClose}
    dismissable={!isLoading}
    title="Before you connect Oura"
    icon="users"
    footer={
      <>
        <Button variant="secondary" onClick={onClose} disabled={isLoading}>Cancel</Button>
        <Button variant="primary" onClick={onAgree} disabled={isLoading}>Agree and continue</Button>
      </>
    }
  >
    <div className="space-y-4 text-sm text-ink">
      <div>
        <p className="font-semibold">Other participants in your challenges will see:</p>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-muted">
          <li>Your steps</li>
          <li>Your weight-loss percentage, never your actual weight</li>
          <li>Your points and rank</li>
        </ul>
      </div>
      <p className="text-ink-muted">
        Oura will ask for four permissions: personal info, daily activity, workouts and heart rate. FitApp needs all four to connect.
        For now it only syncs your steps.
      </p>
    </div>
  </Modal>
)

export default OuraConsentModal
