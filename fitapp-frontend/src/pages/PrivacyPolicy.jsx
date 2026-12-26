import React from 'react'
import LegalLayout from '../components/LegalLayout'

const PrivacyPolicy = () => {
  const currentYear = new Date().getFullYear()
  const lastUpdated = new Date().toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  })

  return (
    <LegalLayout title="Privacy Policy" lastUpdated={lastUpdated}>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">1. Introduction</h2>
          <p>
            Welcome to FitApp ("we," "our," or "us"). We are committed to protecting your privacy and ensuring you have a positive experience while using our fitness challenge application. This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you use our mobile and web application.
          </p>
          <p>
            By using FitApp, you agree to the collection and use of information in accordance with this policy. If you do not agree with our policies and practices, please do not use our service.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">2. Information We Collect</h2>
          
          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.1 Account Information</h3>
          <p>When you sign in with Google, we collect the following information from your Google account:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Google ID:</strong> A unique identifier provided by Google</li>
            <li><strong>Name:</strong> Your display name from your Google account</li>
            <li><strong>Email Address:</strong> Your Google email address</li>
            <li><strong>Profile Picture:</strong> Your Google profile picture URL</li>
          </ul>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.2 Fitness Data</h3>
          <p>Signing in to FitApp only shares your name, email address and profile picture. With your explicit permission, given separately in Data Source Settings, we read and store the following fitness data from the one data source you connect:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Step Count:</strong> Daily step counts</li>
            <li><strong>Workouts:</strong> Workout type, start and end time, and time spent in heart-rate zones (or heart-rate readings during the workout), used to work out Effort</li>
            <li><strong>Weight:</strong> Body weight measurements from Google Health, or the body weight in your WHOOP profile</li>
            <li><strong>Fitness History:</strong> Daily records of the above</li>
          </ul>
          <p className="mt-4">We never request or store sleep or recovery data.</p>
          <p className="mt-4">Google Health is accessed with these read-only scopes:</p>
          <ul className="list-disc pl-6 space-y-2 bg-surface-2 p-4 rounded-xl">
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly</code> - Steps and workouts</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly</code> - Weight and heart rate</li>
          </ul>
          <p className="mt-4">WHOOP is accessed with these scopes:</p>
          <ul className="list-disc pl-6 space-y-2 bg-surface-2 p-4 rounded-xl">
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:cycles</code> - Daily step counts</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:workout</code> - Workouts and heart-rate zones</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:body_measurement</code> - Body weight</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:profile</code> - Account details</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">offline</code> - Keeps the connection working without signing in again</li>
          </ul>
          <p className="mt-4">
            Users who connected Google Fit before it was retired keep syncing steps and weight through the Google Fit scopes they already granted
            (<code className="rounded bg-surface-3 px-1.5 py-0.5">fitness.activity.read</code>, <code className="rounded bg-surface-3 px-1.5 py-0.5">fitness.body.read</code>) until they switch to Google Health or WHOOP, or delete their Google Fit data.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.3 Authentication Tokens</h3>
          <p>To maintain your connection with your fitness data source (Google Health, WHOOP, or a legacy Google Fit connection), we securely store:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>OAuth access tokens (encrypted)</li>
            <li>OAuth refresh tokens (encrypted)</li>
            <li>Token expiration information</li>
          </ul>
          <p>These tokens are necessary to sync your fitness data and are stored securely on our servers.</p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.4 Challenge and Social Data</h3>
          <p>When you participate in fitness challenges, we collect and store:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Challenge participation records</li>
            <li>Your progress and points within challenges</li>
            <li>Leaderboard rankings</li>
            <li>Challenge-related messages and communications</li>
          </ul>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.5 Chat Messages</h3>
          <p>When you use the chat feature within challenges, we store:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Messages you send in challenge chat rooms</li>
            <li>Your user ID and profile picture associated with messages</li>
            <li>Message timestamps</li>
          </ul>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">3. How We Use Your Information</h2>
          <p>We use the information we collect for the following purposes:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>To Provide Our Service:</strong> To enable you to participate in fitness challenges, track your progress, and compete with friends</li>
            <li><strong>To Sync Fitness Data:</strong> To automatically retrieve and display your steps, workouts and weight from the data source you connect (Google Health or WHOOP)</li>
            <li><strong>To Calculate Progress:</strong> To calculate your points, rankings, and progress within challenges</li>
            <li><strong>To Enable Communication:</strong> To allow you to send and receive messages within challenge chat rooms</li>
            <li><strong>To Display Leaderboards:</strong> To show your name, profile picture, and progress on challenge leaderboards (visible to other challenge participants)</li>
            <li><strong>To Maintain Your Account:</strong> To authenticate you and maintain your session</li>
            <li><strong>To Improve Our Service:</strong> To analyze usage patterns and improve the app's functionality</li>
          </ul>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">4. Data Sharing and Disclosure</h2>
          
          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.1 With Other Users</h3>
          <p>When you join a challenge, the following information is visible to other participants in that challenge:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Your name and profile picture</li>
            <li>Your step count and the percentage of weight you have lost, never your actual weight</li>
            <li>Your progress, points, and ranking on the challenge leaderboard</li>
            <li>Messages you send in the challenge chat room</li>
          </ul>
          <p>This information is only shared with participants of challenges you have joined.</p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.2 With Third-Party Services</h3>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Google:</strong> We use Google OAuth for authentication and, if you connect it, the Google Health API to access your fitness data. Your use of these services is subject to Google's Privacy Policy.</li>
            <li><strong>WHOOP:</strong> If you connect WHOOP, we use the WHOOP API to access your fitness data. Your use of WHOOP is subject to WHOOP's Privacy Policy.</li>
            <li><strong>Hosting Services:</strong> We use cloud hosting services to store and process your data. These services are bound by strict confidentiality agreements.</li>
          </ul>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.3 Legal Requirements</h3>
          <p>We may disclose your information if required by law or in response to valid requests by public authorities (e.g., a court or government agency).</p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.4 We Do NOT Sell Your Data</h3>
          <p>We do not sell, rent, or trade your personal information or fitness data to third parties for marketing or advertising purposes.</p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">5. Data Storage and Security</h2>
          <p>We implement appropriate technical and organizational security measures to protect your personal information:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>OAuth tokens are stored in encrypted form</li>
            <li>Data is transmitted using secure HTTPS connections</li>
            <li>Access to user data is restricted to authorized personnel only</li>
            <li>Regular security assessments and updates are performed</li>
          </ul>
          <p className="mt-4">
            However, no method of transmission over the Internet or electronic storage is 100% secure. While we strive to use commercially acceptable means to protect your data, we cannot guarantee absolute security.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">6. Data Retention</h2>
          <p>We retain your information for as long as necessary to provide our services and fulfill the purposes described in this policy:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Account Data:</strong> Retained while your account is active and for a reasonable period after account deletion</li>
            <li><strong>Fitness History:</strong> Retained to provide historical progress tracking, until you delete it</li>
            <li><strong>Challenge Data:</strong> Retained for the duration of the challenge and for historical records</li>
            <li><strong>Chat Messages:</strong> Retained as part of challenge history</li>
          </ul>
          <p>You may delete synced data or request deletion of your account at any time (see Sections 7 and 8).</p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">7. Your Rights and Choices</h2>
          <p>You have the following rights regarding your personal information:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Access:</strong> You can access your personal data through the app's settings</li>
            <li><strong>Correction:</strong> You can update your profile information through the app</li>
            <li><strong>Deletion:</strong> You can delete the data synced from Google Health, WHOOP, or a former Google Fit or Fitbit connection yourself in Data Source Settings, and request deletion of your account and associated data. While a challenge still uses that data, you have to leave it or wait for its official result first. Final points, rankings and weight-loss percentages of finished challenges, and weights you typed in, are kept. For some older weights we can't tell whether you typed them in, so you choose whether to delete those. After you delete Google Fit or Fitbit data, we take no more data from that source</li>
            <li><strong>Disconnect Your Data Source:</strong> You can disconnect Google Health or WHOOP at any time in Data Source Settings, which stops syncing but keeps the data already synced, and revoke FitApp's access through your Google account settings or your WHOOP account</li>
            <li><strong>Opt-Out of Challenges:</strong> You can leave challenges at any time, which will remove your data from that challenge's leaderboard</li>
          </ul>
          <p className="mt-4">To exercise rights you can't use in the app, please contact us using the information provided in Section 10.</p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">8. Account Deletion</h2>
          <p>
            You may request deletion of your account at any time. When you delete your account:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Your account information will be removed from our active databases</li>
            <li>Your fitness data history will be deleted</li>
            <li>Your participation in active challenges will be removed</li>
            <li>Your chat messages may be anonymized or removed, depending on the challenge's status</li>
            <li>Some information may be retained in backup systems for a limited time as required by law or for legitimate business purposes</li>
          </ul>
          <p className="mt-4">
            To delete your account, please contact us at the email address provided below.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">9. Children's Privacy</h2>
          <p>
            FitApp is not intended for children under the age of 13. We do not knowingly collect personal information from children under 13. If you are a parent or guardian and believe your child has provided us with personal information, please contact us immediately so we can delete such information.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">10. Changes to This Privacy Policy</h2>
          <p>
            We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last Updated" date. You are advised to review this Privacy Policy periodically for any changes.
          </p>
          <p>
            Changes to this Privacy Policy are effective when they are posted on this page.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">11. Contact Us</h2>
          <div className="bg-blue-50 p-6 rounded-lg border-l-4 border-blue-500">
            <p className="mb-4">If you have any questions about this Privacy Policy or wish to exercise your rights, please contact us:</p>
            <p>
              <strong>Email:</strong> support@herringm.com<br />
              <strong>Website:</strong> https://fitapp.herringm.com
            </p>
          </div>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">12. Google API Services User Data Policy</h2>
          <p>
            FitApp's use of information received from Google APIs adheres to the{' '}
            <a 
              href="https://developers.google.com/terms/api-services-user-data-policy" 
              target="_blank" 
              rel="noopener noreferrer"
              className="text-blue-600 hover:text-blue-800 underline"
            >
              Google API Services User Data Policy
            </a>, including the Limited Use requirements.
          </p>
          <p className="mt-4">Specifically:</p>
          <ul className="list-disc pl-6 space-y-2">
            <li>We only use data received from Google APIs (Google Health, and Google Fit for legacy connections) to provide fitness tracking and challenge features within our app</li>
            <li>We do not transfer this data to third parties except as necessary to provide our service</li>
            <li>We do not use this data for advertising or marketing purposes</li>
            <li>We do not allow humans to read this data unless you have given explicit consent or it is necessary for security purposes</li>
          </ul>
        </section>

        <hr className="my-10 border-line" />
        
        <footer className="text-center text-sm text-ink-muted mt-8">
          <p>© {currentYear} FitApp. All rights reserved.</p>
        </footer>
    </LegalLayout>
  )
}

export default PrivacyPolicy

