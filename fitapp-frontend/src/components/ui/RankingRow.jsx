import { Link } from 'react-router-dom'
import Icon from './Icon'
import { pointsHistoryPath } from '../../utils/pointTypes'

// A row in a Completed Challenge's rankings. In Points v2 it opens the Points History.
const RankingRow = ({ challengeId, participant, className = '', children }) => {
  if (participant.scoringMode !== 'v2') return <li className={`flex items-center ${className}`}>{children}</li>
  return (
    <li>
      <Link
        to={pointsHistoryPath(challengeId, participant.userId)}
        className={`flex items-center transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2 ${className}`}
      >
        {children}
        <Icon name="chevron-right" className="h-4 w-4 shrink-0 text-ink-subtle" label="Points history" />
      </Link>
    </li>
  )
}

export default RankingRow
