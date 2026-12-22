import { useState, useContext, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { UserContext } from '../context/UserContext'
import { useChallenge } from '../context/ChallengeContext'
import { useLeaderboard } from '../hooks/useLeaderboard'
import { getApiUrl, authHeaders } from '../utils/apiService'
import { compressImage } from '../utils/imageCompression'
import { isChallengeAdmin } from '../utils/challengeAdmin'
import Modal from './ui/Modal'
import Icon from './ui/Icon'

const Fact = ({ icon, label, children, className = '' }) => (
  <div className={`flex items-start gap-3 rounded-xl bg-surface-2 p-3 ${className}`}>
    <Icon name={icon} className="mt-0.5 h-5 w-5 shrink-0 text-brand-ink" />
    <div className="min-w-0">
      <p className="text-xs font-medium text-ink-muted">{label}</p>
      <div className="font-semibold text-ink">{children}</div>
    </div>
  </div>
)

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']

const day = (date) => (date || '').slice(0, 10)

// Dates are saved with a time that is ignored; keep it as it was.
const withDay = (date, newDay) => `${newDay}${(date || '').slice(10)}`

const toEditData = (challenge) => ({
  name: challenge?.name || '',
  botName: challenge?.botName || '',
  stepGoal: challenge?.stepGoal || '',
  startDate: day(challenge?.startDate),
  endDate: day(challenge?.endDate),
  weighInDay: (challenge?.weighInDay || 'monday').toLowerCase(),
  scoringMode: challenge?.scoringMode || 'classic'
})

const ChallengeInfoModal = ({ challenge, isOpen, onClose, onUpdate }) => {
  const { user } = useContext(UserContext)
  const navigate = useNavigate()
  const [isEditing, setIsEditing] = useState(false)
  const [isQuitting, setIsQuitting] = useState(false)
  const modalRef = useRef(null)
  
  // Focus the dialog content when it opens (Modal handles Escape and scroll lock)
  useEffect(() => {
    if (isOpen && modalRef.current) {
      modalRef.current.focus()
    }
  }, [isOpen])
  const [editData, setEditData] = useState(() => toEditData(challenge))
  // The challenge as the server had it when editing began. Its fixedFields can't change any more.
  const [saved, setSaved] = useState(challenge)
  const [selectedPhoto, setSelectedPhoto] = useState(null)
  const [photoPreview, setPhotoPreview] = useState(null)
  const [isSaving, setIsSaving] = useState(false)

  const isAdmin = isChallengeAdmin(challenge, user)

  const { saveChallenge } = useChallenge()
  const queryClient = useQueryClient()
  const { data: people = [] } = useLeaderboard(isOpen ? challenge?._id : undefined)
  const peopleCount = people.length || challenge?.participants?.length || 0
  const otherParticipants = people.filter((p) => p.userId !== user?.sub)
  const [newAdminId, setNewAdminId] = useState('')
  const [isTransferring, setIsTransferring] = useState(false)

  // Update editData when challenge changes
  useEffect(() => {
    if (challenge) {
      setEditData(toEditData(challenge))
      setSaved(challenge)
      setSelectedPhoto(null)
      setPhotoPreview(null)
    }
  }, [challenge])

  const fixedFields = saved?.fixedFields || []
  const isFixed = (field) => fixedFields.includes(field)
  const hasStarted = fixedFields.length > 0
  const editField = (field) => ({
    id: `challenge-${field}-edit`,
    value: editData[field],
    disabled: isFixed(field),
    onChange: (e) => setEditData({ ...editData, [field]: e.target.value }),
    className: 'input disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-ink-muted'
  })
  const editLabel = (field, text) => (
    <label className="label flex items-center gap-1.5" htmlFor={`challenge-${field}-edit`}>
      {text}
      {isFixed(field) && (
        <>
          <Icon name="lock" className="h-3.5 w-3.5 text-ink-muted" />
          <span className="sr-only">(fixed)</span>
        </>
      )}
    </label>
  )

  // Load the latest version first: it says which fields are fixed.
  const handleEdit = async () => {
    try {
      const res = await fetch(`${getApiUrl()}/api/challenge/${challenge._id}`, { headers: authHeaders() })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const latest = await res.json()
      setSaved(latest)
      setEditData(toEditData(latest))
      setIsEditing(true)
    } catch (err) {
      console.error('❌ Could not load the challenge to edit:', err)
      alert('Could not load the challenge. Please try again.')
    }
  }

  const handlePhotoChange = async (e) => {
    const file = e.target.files[0]
    if (!file) return

    // Check if it's an image
    if (!file.type.startsWith('image/')) {
      alert('Please select a valid image file')
      e.target.value = ''
      return
    }

    try {
      // Compress the image to stay under 5MB
      const compressedFile = await compressImage(file, 5, 1920)
      setSelectedPhoto(compressedFile)
      
      // Create preview URL from compressed file
      const reader = new FileReader()
      reader.onload = (e) => setPhotoPreview(e.target.result)
      reader.onerror = () => {
        alert('Failed to read image file')
        e.target.value = ''
      }
      reader.readAsDataURL(compressedFile)
    } catch (err) {
      alert(err.message || 'Failed to process image. Please try a different image.')
      e.target.value = ''
    }
  }

  const removePhoto = () => {
    setSelectedPhoto(null)
    setPhotoPreview(null)
    // Reset file input
    const fileInput = document.getElementById('challenge-photo-edit')
    if (fileInput) fileInput.value = ''
  }

  const handleSave = async () => {
    if (!challenge?._id) {
      alert('Challenge ID is missing. Please refresh and try again.')
      return
    }

    if (!user?.sub) {
      alert('User information is missing. Please log in again.')
      return
    }

    setIsSaving(true)

    try {
      const apiUrl = getApiUrl()
      let detailsUpdated = false
      let photoUpdated = false
      
      // First, update the details that changed
      const before = toEditData(saved)
      const changes = {}
      for (const field of Object.keys(before)) {
        const value = typeof editData[field] === 'string' ? editData[field].trim() : editData[field]
        if (isFixed(field) || value === '' || value === before[field]) continue
        if (field === 'stepGoal') changes.stepGoal = Number(value)
        else if (field === 'startDate' || field === 'endDate') changes[field] = withDay(saved[field], value)
        else changes[field] = value
      }

      if (Object.keys(changes).length > 0) {
        const updateResponse = await fetch(`${apiUrl}/api/challenge/${challenge._id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders()
          },
          body: JSON.stringify(changes)
        })

        if (!updateResponse.ok) {
          const errorData = await updateResponse.json().catch(() => ({ error: 'Failed to update challenge' }))
          throw new Error(errorData.error || 'Failed to update challenge')
        }

        detailsUpdated = true
        console.log('✅ Challenge details updated')
      }

      // Then, upload photo if one was selected
      if (selectedPhoto) {
        try {
          const formData = new FormData()
          formData.append('photo', selectedPhoto)

          const photoResponse = await fetch(`${apiUrl}/api/challenge/${challenge._id}/photo`, {
            method: 'PUT',
            headers: authHeaders(),
            body: formData
          })

          if (!photoResponse.ok) {
            const errorText = await photoResponse.text()
            console.error('❌ Photo upload failed:', errorText)
            
            // Check if it's a file size error
            if (errorText.includes('File too large') || errorText.includes('MulterError')) {
              throw new Error('File is too large. Maximum size is 5MB. Please choose a smaller image.')
            }
            
            throw new Error(`Photo upload failed: ${errorText}`)
          }

          photoUpdated = true
          const photoResult = await photoResponse.json()
          console.log('✅ Photo uploaded successfully:', photoResult)
        } catch (photoError) {
          console.error('❌ Photo upload failed:', photoError)
          if (detailsUpdated) {
            alert(`Challenge details were updated, but photo upload failed: ${photoError.message}`)
          } else {
            throw photoError
          }
        }
      }

      // If nothing was updated, just close the editor
      if (!detailsUpdated && !photoUpdated) {
        setIsEditing(false)
        setIsSaving(false)
        return
      }

      // Fetch the updated challenge from the backend to get all latest data
      const fetchResponse = await fetch(`${apiUrl}/api/challenge/${challenge._id}`, { headers: authHeaders() })
      if (fetchResponse.ok) {
        const updatedChallenge = await fetchResponse.json()
        onUpdate(updatedChallenge)
        console.log('✅ Challenge updated successfully')
      } else {
        // If fetch fails, construct updated challenge from what we know
        const updatedChallenge = { ...saved, ...changes }
        onUpdate(updatedChallenge)
        console.log('⚠️ Updated challenge locally (could not fetch from server)')
      }

      setIsEditing(false)
      setSelectedPhoto(null)
      setPhotoPreview(null)
    } catch (err) {
      console.error('❌ Error saving challenge:', err)
      alert(`Error updating challenge: ${err.message}`)
    } finally {
      setIsSaving(false)
    }
  }

  const handleCancel = () => {
    setEditData(toEditData(saved))
    setSelectedPhoto(null)
    setPhotoPreview(null)
    setIsEditing(false)
  }

  const handleLocalCleanup = (shouldNavigate = false) => {
    // Delete chat data from localStorage
    if (challenge?._id) {
      if (window.deleteChatData) {
        window.deleteChatData(challenge._id);
      } else {
        const chatKey = `chat_${challenge._id}`;
        localStorage.removeItem(chatKey);
        console.log('🗑️ Deleted chat data for challenge:', challenge._id);
      }
    }
    
    // Clear challenge from context and localStorage immediately
    localStorage.removeItem('fitapp_challenge');
    console.log('🧹 Cleared challenge from localStorage');
    
    // Set flag to prevent auto-reloading of challenges
    sessionStorage.setItem('fitapp_challenge_cleared', Date.now().toString());
    console.log('🚫 Set flag to prevent auto-challenge reload');
    
    // Close modal
    onClose();
    
    // Navigate to dashboard instead of reloading to avoid route-specific issues
    if (shouldNavigate) {
      setTimeout(() => {
        navigate('/dashboard', { replace: true });
      }, 100);
    } else {
      // For other cases (like leaving challenge), reload the page
      setTimeout(() => {
        window.location.reload();
      }, 500);
    }
  }

  const handleDeleteChallenge = async () => {
    if (window.confirm('Are you sure you want to DELETE this challenge? This action cannot be undone and will remove all participant data and chat history.')) {
      setIsQuitting(true)
      
      try {
        console.log('🗑️ Deleting challenge:', challenge._id)
        
        // Call the backend deletion endpoint directly
        const response = await fetch(`${getApiUrl()}/api/challenge/${challenge._id}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders()
          },
          body: JSON.stringify({ _delete: true })
        })

        if (response.ok) {
          const result = await response.json()
          console.log('✅ Challenge deleted successfully:', result)
          
          // Show success message
          alert(`Challenge "${challenge.name}" has been deleted successfully.`)
          
          // Use the centralized cleanup function with navigation to dashboard
          // This avoids reloading on /challenges route which can cause 502 errors
          handleLocalCleanup(true);
        } else {
          const error = await response.json()
          console.error('❌ Failed to delete challenge:', error)
          alert(`Failed to delete challenge: ${error.error}`)
          setIsQuitting(false)
        }
      } catch (error) {
        console.error('❌ Error deleting challenge:', error)
        alert('Failed to delete challenge. Please try again.')
        setIsQuitting(false)
      }
    }
  }

  const handleTransferAdmin = async () => {
    const newAdmin = otherParticipants.find((p) => p.userId === newAdminId)
    if (!newAdmin) return
    if (!window.confirm(`Make ${newAdmin.name} the Challenge Admin? You will no longer be able to edit or delete this challenge, and only ${newAdmin.name} can hand the role back.`)) return

    setIsTransferring(true)
    try {
      const response = await fetch(`${getApiUrl()}/api/challenge/${challenge._id}/transfer-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ userId: newAdmin.userId })
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Please try again.')

      setNewAdminId('')
      saveChallenge(result.challenge) // the dialog stays open and now offers "Leave challenge"
      queryClient.invalidateQueries({ queryKey: ['challenges'] })
      alert(`${newAdmin.name} is now the Challenge Admin.`)
    } catch (err) {
      alert(`Could not change the Challenge Admin: ${err.message}`)
    } finally {
      setIsTransferring(false)
    }
  }

  const handleLeaveChallenge = async () => {
    // Prevent leaving if user is admin or challenge is being quit
    if (isAdmin || isQuitting) {
      console.log('🚫 Cannot leave challenge: User is admin or challenge is being quit');
      return;
    }

    // Validate challenge state
    if (!challenge || !challenge._id) {
      alert('Challenge data is invalid. Please refresh the page and try again.');
      return;
    }

    if (!user || !user.sub) {
      alert('User data is invalid. Please log in again and try again.');
      return;
    }

    if (window.confirm('Are you sure you want to leave this challenge? You will lose all your progress and points.')) {
      try {
        console.log(`🚪 Attempting to leave challenge ${challenge._id} for user ${user.sub}`);
        console.log(`🔍 Challenge object:`, challenge);
        console.log(`👤 User object:`, user);
        
        // Validate challenge ID and user ID before making the request
        if (!challenge._id) {
          throw new Error('Challenge ID is missing. Please refresh the page and try again.');
        }
        
        if (!user.sub) {
          throw new Error('User ID is missing. Please log in again and try again.');
        }
        
        const apiUrl = `${getApiUrl()}/api/leaderboard/${challenge._id}/participants/${user.sub}`;
        console.log(`🔗 API URL: ${apiUrl}`);
        
        // Create a timeout promise
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Request timeout. Please try again.')), 10000); // 10 second timeout
        });
        
        // Race between fetch and timeout
        const response = await Promise.race([
          fetch(apiUrl, {
            method: 'DELETE',
            headers: authHeaders(),
          }),
          timeoutPromise
        ]);

        console.log(`📤 Leave challenge response status: ${response.status}`);

        if (response.ok) {
          const result = await response.json();
          console.log('✅ Successfully left challenge:', result);
          
          // Delete chat data from localStorage
          if (challenge?._id) {
            if (window.deleteChatData) {
              window.deleteChatData(challenge._id);
            } else {
              const chatKey = `chat_${challenge._id}`;
              localStorage.removeItem(chatKey);
              console.log('🗑️ Deleted chat data for challenge:', challenge._id);
            }
          }
          
          // Clear challenge from context and localStorage immediately
          localStorage.removeItem('fitapp_challenge');
          console.log('🧹 Cleared challenge from localStorage');
          
          // Set flag to prevent auto-reloading of challenges
          sessionStorage.setItem('fitapp_challenge_cleared', Date.now().toString());
          console.log('🚫 Set flag to prevent auto-challenge reload');
          
          // Close modal and refresh the page to update the UI
          onClose();
          
          // Add a small delay to ensure backend changes are processed
          setTimeout(() => {
            window.location.reload();
          }, 500);
          
        } else {
          const errorData = await response.json();
          console.error('❌ Leave challenge failed:', errorData);
          
          // Provide more specific error messages
          let errorMessage = 'Failed to leave challenge. ';
          if (errorData.error) {
            if (errorData.error.includes('already a participant')) {
              errorMessage += 'You are no longer a participant in this challenge.';
              // If user is no longer a participant, clean up locally and close modal
              handleLocalCleanup();
              return;
            } else if (errorData.error.includes('not found')) {
              errorMessage += 'Challenge not found or already deleted.';
              // If challenge is not found, clean up locally and close modal
              handleLocalCleanup();
              return;
            } else {
              errorMessage += errorData.error;
            }
          } else {
            errorMessage += 'Please try again.';
          }
          
          alert(errorMessage);
        }
      } catch (error) {
        console.error('❌ Error leaving challenge:', error);
        console.error('❌ Error details:', {
          message: error.message,
          stack: error.stack,
          name: error.name,
          challengeId: challenge?._id,
          userId: user?.sub
        });
        
        // Provide more specific error messages
        let errorMessage = 'Failed to leave challenge. ';
        if (error.message.includes('fetch')) {
          errorMessage += 'Network error. Please check your connection and try again.';
        } else if (error.message.includes('Failed to fetch')) {
          errorMessage += 'Network error. Please check your connection and try again.';
        } else if (error.message.includes('challenge')) {
          errorMessage += 'Challenge data error. Please refresh the page and try again.';
        } else {
          errorMessage += `Error: ${error.message}`;
        }
        
        alert(errorMessage);
      }
    }
  }



  if (!isOpen) return null

  const weighIn = challenge?.weighInDay
    ? challenge.weighInDay.charAt(0).toUpperCase() + challenge.weighInDay.slice(1)
    : 'Not set'


  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEditing ? 'Edit challenge' : 'Challenge info'}
      icon={isEditing ? 'edit' : 'info'}
      footer={
        isEditing ? (
          <>
            <button onClick={handleCancel} disabled={isSaving} className="btn btn-secondary">
              Cancel
            </button>
            <button onClick={handleSave} disabled={isSaving} className="btn btn-primary">
              {isSaving ? 'Saving...' : 'Save changes'}
            </button>
          </>
        ) : null
      }
    >
      <div ref={modalRef} tabIndex={-1} className="focus:outline-none">
        {isEditing ? (
          <div className="space-y-5">
            <div>
              {editLabel('name', 'Challenge name')}
              <input {...editField('name')} type="text" required />
            </div>

            <div>
              <label className="label" htmlFor="challenge-photo-edit">
                Challenge photo
              </label>
              <div className="space-y-3">
                {!photoPreview && challenge?.photo && (
                  <div>
                    <img
                      src={`${getApiUrl()}${challenge.photo}`}
                      alt="Current challenge photo"
                      className="h-32 w-full rounded-xl border border-line object-cover"
                      onError={(e) => {
                        e.target.style.display = 'none'
                      }}
                    />
                    <p className="mt-1 text-xs text-ink-muted">Current photo</p>
                  </div>
                )}

                {photoPreview && (
                  <div className="relative">
                    <img src={photoPreview} alt="New challenge photo preview" className="h-32 w-full rounded-xl border border-line object-cover" />
                    <button
                      type="button"
                      onClick={removePhoto}
                      className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80"
                      aria-label="Remove photo"
                    >
                      <Icon name="x" className="h-4 w-4" />
                    </button>
                    <p className="mt-1 text-xs text-ink-muted">New photo preview</p>
                  </div>
                )}

                <input
                  id="challenge-photo-edit"
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoChange}
                  className="input file:mr-3 file:rounded-lg file:border-0 file:bg-brand-soft file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-brand-ink"
                />
                <p className="text-xs text-ink-muted">
                  Images are compressed automatically. Max size 5MB. JPG, PNG or GIF.
                </p>
              </div>
            </div>

            <div>
              {editLabel('botName', 'Bot name')}
              <input {...editField('botName')} type="text" required />
            </div>

            {hasStarted && (
              <p className="flex items-start gap-2 rounded-xl bg-surface-2 px-4 py-3 text-sm text-ink-muted">
                <Icon name="lock" className="mt-0.5 h-4 w-4 shrink-0" />
                {isFixed('endDate')
                  ? 'This challenge is over, so its rules and dates are fixed.'
                  : 'This challenge has started, so its rules are fixed. The end date can only move later.'}
              </p>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                {editLabel('startDate', 'Start date')}
                <input {...editField('startDate')} type="date" required />
              </div>
              <div>
                {editLabel('endDate', 'End date')}
                <input {...editField('endDate')} type="date" min={hasStarted ? day(saved?.endDate) : editData.startDate} required />
              </div>
              <div>
                {editLabel('stepGoal', 'Daily step goal')}
                <input {...editField('stepGoal')} type="number" inputMode="numeric" min="1" required />
              </div>
              <div>
                {editLabel('weighInDay', 'Weekly weigh-in day')}
                <select {...editField('weighInDay')}>
                  {DAYS.map((d) => (
                    <option key={d} value={d}>{d.charAt(0).toUpperCase() + d.slice(1)}</option>
                  ))}
                </select>
              </div>
              <div>
                {editLabel('scoringMode', 'Scoring')}
                <select {...editField('scoringMode')}>
                  <option value="classic">Classic</option>
                  <option value="v2">Points v2</option>
                </select>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="card-brand p-4">
              <h3 className="text-lg font-semibold text-white">{challenge?.name}</h3>
              <p className="mt-1 flex items-center gap-1.5 text-sm text-blue-100">
                <Icon name="calendar" className="h-4 w-4" />
                {challenge?.startDate} – {challenge?.endDate}
              </p>
              {challenge?.scoringMode === 'v2' && (
                <span className="chip mt-3 bg-[rgb(255_255_255/0.18)] text-white">Points v2</span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Fact icon="target" label="Daily goal">
                {challenge?.stepGoal?.toLocaleString()} steps
              </Fact>
              <Fact icon="bot" label="Bot">
                {challenge?.botName || 'Bot'}
              </Fact>
              <Fact icon="hash" label="Challenge code">
                <span className="font-mono tracking-widest">{challenge?.challengeCode}</span>
              </Fact>
              <Fact icon="calendar-check" label="Weigh-in day">
                {weighIn}
              </Fact>
              <Fact icon="users" label="Participants" className="sm:col-span-2">
                {peopleCount} {peopleCount === 1 ? 'person' : 'people'}
                <p className="mt-0.5 break-words text-sm font-normal text-ink-muted">
                  {people
                    .map((p) => (isChallengeAdmin(challenge, { sub: p.userId, email: p.email }) ? `${p.name} (Challenge Admin)` : p.name))
                    .join(', ')}
                </p>
              </Fact>
            </div>

            {isAdmin && !isQuitting && (
              <div className="border-t border-line pt-4">
                <h3 className="section-title mb-3 flex items-center gap-2">
                  <Icon name="crown" className="h-4 w-4" />
                  Challenge Admin controls
                </h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button onClick={handleEdit} className="btn btn-secondary">
                    <Icon name="edit" className="h-4 w-4" />
                    Edit
                  </button>
                  <button onClick={handleDeleteChallenge} className="btn btn-danger">
                    <Icon name="trash" className="h-4 w-4" />
                    Delete
                  </button>
                </div>
              </div>
            )}

            {isAdmin && !isQuitting && (
              <div className="border-t border-line pt-4">
                <label className="label" htmlFor="challenge-new-admin">
                  Make someone else Challenge Admin
                </label>
                {otherParticipants.length > 0 ? (
                  <>
                    <div className="flex gap-2">
                      <select
                        id="challenge-new-admin"
                        value={newAdminId}
                        onChange={(e) => setNewAdminId(e.target.value)}
                        disabled={isTransferring}
                        className="input min-w-0 flex-1"
                      >
                        <option value="">Choose a participant</option>
                        {otherParticipants.map((p) => (
                          <option key={p.userId} value={p.userId}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      <button onClick={handleTransferAdmin} disabled={!newAdminId || isTransferring} className="btn btn-secondary">
                        {isTransferring ? 'Saving...' : 'Hand over'}
                      </button>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">
                      You stay in the challenge, and can leave it once someone else is Challenge Admin.
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-ink-muted">Nobody else has joined yet.</p>
                )}
              </div>
            )}

            {!isAdmin && !isQuitting && (
              <div className="border-t border-line pt-4">
                <h3 className="section-title mb-3">Participant controls</h3>
                <button onClick={handleLeaveChallenge} className="btn btn-danger w-full">
                  <Icon name="log-out" className="h-4 w-4" />
                  Leave challenge
                </button>
              </div>
            )}

            {isQuitting && (
              <div className="callout callout-warning">
                <span className="mt-0.5 h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-amber-600 border-t-transparent" />
                <p>Deleting challenge. Please wait while we clean up the data.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

export default ChallengeInfoModal 