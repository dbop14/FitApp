const { redactEmail } = require('./redact');
const { google } = require('googleapis');
const { startStoring } = require('../services/health/legacyStorage');

/**
 * Helper function to ensure Google OAuth tokens are valid and refresh proactively
 * Refreshes tokens if they're expired or will expire within 1 day
 * This ensures tokens stay valid for 30 days after login
 * 
 * @param {Object} user - User document from MongoDB
 * @returns {Object} - { oauth2Client, refreshed: boolean }
 */
async function ensureValidGoogleTokens(user) {
  if (!user || !user.accessToken) {
    throw new Error('User or access token not found');
  }

  // Check if we have the required environment variables
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    throw new Error('Google OAuth configuration missing');
  }

  // Set up OAuth2 client
  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.GOOGLE_REDIRECT_URI
  );
  oauth2Client.setCredentials({
    access_token: user.accessToken,
    refresh_token: user.refreshToken,
    expiry_date: user.tokenExpiry
  });

  // Check token validity
  const now = Date.now();
  const oneDayInMs = 24 * 60 * 60 * 1000; // 1 day in milliseconds
  const isExpired = !user.tokenExpiry || user.tokenExpiry < now;
  const expiresSoon = user.tokenExpiry && user.tokenExpiry < (now + oneDayInMs);
  const shouldRefresh = expiresSoon && user.refreshToken; // Only refresh if we have a refresh token

  // If token is expired and no refresh token, user needs to re-authenticate
  if (isExpired && !user.refreshToken) {
    throw new Error('No refresh token available. User needs to re-authenticate.');
  }

  // If token needs refresh and we have a refresh token, refresh it
  if (shouldRefresh) {

    try {
      const timeUntilExpiry = user.tokenExpiry ? Math.round((user.tokenExpiry - now) / (60 * 60 * 1000)) : 'unknown';
      console.log(`🔄 Proactively refreshing token for user: ${redactEmail(user.email)} (expires in ${timeUntilExpiry} hours)`);
      
      const { credentials } = await oauth2Client.refreshAccessToken();
      
      // Update user with new tokens, preserving the refresh token
      user.accessToken = credentials.access_token;
      user.tokenExpiry = credentials.expiry_date;
      // Important: Preserve the refresh token (it may not be in credentials if already set)
      if (credentials.refresh_token) {
        user.refreshToken = credentials.refresh_token;
      }
      const done = await startStoring(user.googleId, 'google-fit');
      try {
        await user.save();
      } finally {
        done();
      }
      
      // Update OAuth2 client with new credentials
      oauth2Client.setCredentials({
        access_token: credentials.access_token,
        refresh_token: user.refreshToken, // Always use stored refresh token
        expiry_date: credentials.expiry_date
      });
      
      const newExpiryHours = credentials.expiry_date ? Math.round((credentials.expiry_date - Date.now()) / (60 * 60 * 1000)) : 'unknown';
      console.log(`✅ Token refreshed successfully. New token expires in ${newExpiryHours} hours`);
      
      return { oauth2Client, refreshed: true };
    } catch (refreshError) {
      // Only the message: the error object holds the request, tokens and client secret included.
      console.error('❌ Failed to refresh token:', refreshError.message);
      if (refreshError.message.includes('No refresh token is set') || refreshError.message.includes('invalid_grant')) {
        throw new Error('Refresh token invalid. User needs to re-authenticate with Google.');
      }
      throw new Error(`Failed to refresh access token: ${refreshError.message}`);
    }
  }

  return { oauth2Client, refreshed: false };
}

module.exports = { ensureValidGoogleTokens };

