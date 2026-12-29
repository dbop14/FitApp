const express = require('express')
const router = express.Router()
const User = require('../models/User')
const ChallengeParticipant = require('../models/ChallengeParticipant')
const { verifySignInToken } = require('../config/auth')
const { shownSteps } = require('../services/health')

// Store active SSE connections
const activeConnections = new Map()

// Helper function to verify JWT token
const verifyToken = (token) => {
  try {
    return verifySignInToken(token)
  } catch (error) {
    return null
  }
}

// Sends { steps, weight, lastSync } of a User, one after the other: an older update may not
// arrive after a newer one.
const sendUserData = (conn, { steps, weight, lastSync }) => {
  conn.lastSent = { steps, weight, lastSync }
  conn.sending = (conn.sending || Promise.resolve()).then(async () => {
    const data = { type: 'userData', data: { steps: await shownSteps(conn.googleId, steps), weight, lastSync } }
    if (conn.res.destroyed || conn.res.closed) return
    conn.res.write(`data: ${JSON.stringify(data)}\n\n`)
    if (typeof conn.res.flush === 'function') conn.res.flush()
  }).catch((error) => {
    // ECONNRESET/EPIPE are normal when the client disconnects; the close handler cleans up
    if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') console.error('Error writing to SSE connection:', error)
  })
}

// SSE endpoint for user data updates
router.get('/events/:googleId', async (req, res) => {
  const { googleId } = req.params
  // Accept token from query param (EventSource doesn't support headers)
  const token = req.query.token || req.headers.authorization?.replace('Bearer ', '')
  
  if (!token) {
    return res.status(401).json({ error: 'No token provided' })
  }
  
  // Verify JWT token
  const decoded = verifyToken(token)
  if (!decoded) {
    return res.status(401).json({ error: 'Invalid token' })
  }
  
  // Verify user can only access their own data
  if (decoded.googleId !== googleId) {
    return res.status(403).json({ error: 'Forbidden' })
  }

  // Set up SSE headers
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no') // Disable nginx buffering
  // Force HTTP/1.1 or HTTP/2 - SSE doesn't work reliably with HTTP/3/QUIC
  // Set Alt-Svc header to clear any HTTP/3 hints (if supported by proxy)
  res.setHeader('Alt-Svc', 'clear')
  // Additional header to hint at HTTP/1.1 compatibility
  res.setHeader('X-Protocol-Version', 'HTTP/1.1')
  
  // Flush headers immediately to establish connection
  res.flushHeaders()
  
  // Send initial connection message
  res.write(`: connected\n\n`)
  
  // Flush the initial message to ensure it's sent immediately
  if (typeof res.flush === 'function') {
    res.flush()
  }
  
  // Store connection
  const connectionId = `${googleId}-${Date.now()}`
  activeConnections.set(connectionId, { res, googleId, lastSent: null })
  
  console.log(`✅ SSE connection established for user ${googleId} (${connectionId})`)
  
  // Send initial data
  try {
    const user = await User.findOne({ googleId })
    if (user) {
      const connection = activeConnections.get(connectionId)
      if (connection) sendUserData(connection, user)
    }
  } catch (error) {
    console.error('Error sending initial data:', error)
  }
  
  // Set up MongoDB change stream for user data
  // Note: This requires MongoDB replica set or sharded cluster
  // For standalone MongoDB, we'll use polling instead
  let changeStream = null
  
  try {
    // Try to use change streams (requires replica set)
    // Check if we're connected to a replica set
    const mongoClient = User.db.client
    const adminDb = mongoClient.db().admin()
    const serverStatus = await adminDb.serverStatus()
    
    if (serverStatus.repl) {
      console.log('✅ MongoDB replica set detected, using change streams')
      changeStream = User.watch([
        { $match: { 'fullDocument.googleId': googleId } }
      ], { fullDocument: 'updateLookup' })
      
      changeStream.on('change', (change) => {
        if (change.operationType === 'update' || change.operationType === 'replace') {
          const updatedUser = change.fullDocument
          if (updatedUser && updatedUser.googleId === googleId) {
            const connections = Array.from(activeConnections.values())
              .filter(conn => conn.googleId === googleId && conn.res)
            
            connections.forEach(conn => {
              if (!conn.res.destroyed && !conn.res.closed) sendUserData(conn, updatedUser)
            })
          }
        }
      })
      
      changeStream.on('error', (error) => {
        console.error('Change stream error:', error)
        // Fall back to polling if change streams fail
        changeStream = null
      })
    } else {
      console.log('⚠️ MongoDB standalone detected, using polling fallback')
    }
  } catch (error) {
    console.log('⚠️ Change streams not available, using polling:', error.message)
    // Fall back to polling
  }
  
  // Helper to check if connection is still writable
  const isConnectionAlive = () => {
    const connection = activeConnections.get(connectionId)
    return connection && connection.res && !connection.res.destroyed && !connection.res.closed
  }
  
  // Keep-alive interval to prevent Cloudflare tunnel timeout
  // Send a comment line every 30 seconds to keep connection alive
  const keepAliveInterval = setInterval(() => {
    try {
      if (!isConnectionAlive()) {
        clearInterval(keepAliveInterval)
        return
      }
      
      const connection = activeConnections.get(connectionId)
      if (connection && connection.res && !connection.res.destroyed && !connection.res.closed) {
        // Send keep-alive comment (SSE comment lines start with :)
        connection.res.write(`: keep-alive ${Date.now()}\n\n`)
      } else {
        clearInterval(keepAliveInterval)
      }
    } catch (error) {
      // Connection closed - will be cleaned up
      if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
        console.error('Error sending keep-alive:', error)
      }
      clearInterval(keepAliveInterval)
    }
  }, 30000) // Send keep-alive every 30 seconds
  
  // Polling fallback (if change streams not available or failed)
  const pollInterval = setInterval(async () => {
    try {
      // Check if connection is still alive before polling
      if (!isConnectionAlive()) {
        clearInterval(pollInterval)
        clearInterval(keepAliveInterval)
        return
      }
      
      const user = await User.findOne({ googleId })
      if (user) {
        const connection = activeConnections.get(connectionId)
        
        if (connection && connection.res && !connection.res.destroyed && !connection.res.closed) {
          // Only send if data changed
          const lastSent = connection.lastSent
          const hasChanged = !lastSent || 
            lastSent.steps !== user.steps ||
            lastSent.weight !== user.weight ||
            (lastSent.lastSync?.getTime() !== user.lastSync?.getTime())
          
          if (hasChanged) {
            sendUserData(connection, user)
            console.log(`📡 Sent update to ${googleId}`)
          }
        } else {
          // Connection is dead, clean up
          clearInterval(pollInterval)
          clearInterval(keepAliveInterval)
          activeConnections.delete(connectionId)
        }
      }
    } catch (error) {
      console.error('Polling error:', error)
    }
  }, 5000) // Poll every 5 seconds
  
  // Clean up on client disconnect
  req.on('close', () => {
    const connection = activeConnections.get(connectionId)
    if (connection) {
      console.log(`🔌 SSE connection closed for user ${googleId} (${connectionId})`)
      activeConnections.delete(connectionId)
      if (changeStream && typeof changeStream.close === 'function') {
        try {
          const closeResult = changeStream.close()
          if (closeResult && typeof closeResult.catch === 'function') {
            closeResult.catch(() => {}) // Silently handle close errors
          }
        } catch (err) {
          // Ignore errors when closing change stream
        }
      }
      clearInterval(pollInterval)
      clearInterval(keepAliveInterval)
    }
  })
  
  // Handle errors
  req.on('error', (error) => {
    // ECONNRESET is normal when client disconnects - don't log as error
    if (error.code === 'ECONNRESET' || error.code === 'EPIPE') {
      const connection = activeConnections.get(connectionId)
      if (connection) {
        console.log(`🔌 SSE connection reset for user ${googleId} (${connectionId})`)
        activeConnections.delete(connectionId)
        if (changeStream && typeof changeStream.close === 'function') {
          try {
            const closeResult = changeStream.close()
            if (closeResult && typeof closeResult.catch === 'function') {
              closeResult.catch(() => {})
            }
          } catch (err) {
            // Ignore errors when closing change stream
          }
        }
        clearInterval(pollInterval)
        clearInterval(keepAliveInterval)
      }
    } else {
      // Only log unexpected errors
      console.error(`❌ SSE connection error for user ${googleId}:`, error)
      activeConnections.delete(connectionId)
      if (changeStream && typeof changeStream.close === 'function') {
        try {
          const closeResult = changeStream.close()
          if (closeResult && typeof closeResult.catch === 'function') {
            closeResult.catch(() => {})
          }
        } catch (err) {
          // Ignore errors when closing change stream
        }
      }
      clearInterval(pollInterval)
      clearInterval(keepAliveInterval)
    }
  })
  
  // Also handle response errors
  res.on('error', (error) => {
    if (error.code !== 'ECONNRESET' && error.code !== 'EPIPE') {
      console.error(`❌ SSE response error for user ${googleId}:`, error)
    }
    activeConnections.delete(connectionId)
    if (changeStream && typeof changeStream.close === 'function') {
      try {
        const closeResult = changeStream.close()
        if (closeResult && typeof closeResult.catch === 'function') {
          closeResult.catch(() => {})
        }
      } catch (err) {
        // Ignore errors when closing change stream
      }
    }
    clearInterval(pollInterval)
    clearInterval(keepAliveInterval)
  })
})

// Helper function to broadcast updates (can be called from other routes)
const broadcastUserUpdate = (googleId, data) => {
  const connections = Array.from(activeConnections.values())
    .filter(conn => conn.googleId === googleId && conn.res)
  
  if (connections.length > 0) {
    connections.forEach(conn => {
      if (!conn.res.destroyed && !conn.res.closed) {
        sendUserData(conn, data)
        console.log(`📡 Broadcasted update to ${googleId}`)
      } else {
        // Connection is dead, find and remove it
        const connectionId = Array.from(activeConnections.entries())
          .find(([, c]) => c.res === conn.res)?.[0]
        if (connectionId) {
          activeConnections.delete(connectionId)
        }
      }
    })
  }
}

module.exports = { router, broadcastUserUpdate }

