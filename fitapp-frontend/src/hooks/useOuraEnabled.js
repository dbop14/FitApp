import { useEffect, useState } from 'react'
import { getApiUrl } from '../utils/apiService'

// Whether Oura is switched on, for pages where nobody is signed in. Off until the server says
// otherwise, also if asking fails.
const useOuraEnabled = () => {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let current = true
    fetch(`${getApiUrl()}/api/auth/oura/enabled`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => current && setEnabled(body?.enabled === true))
      .catch(() => {})
    return () => { current = false }
  }, [])
  return enabled
}

export default useOuraEnabled
