import React from 'react'
import LegalLayout from '../components/LegalLayout'

const PrivacyPolicy = () => {
  const currentYear = new Date().getFullYear()
  const lastUpdated = 'January 1, 2027' // change it whenever this page changes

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
            <li><strong>Profile Picture:</strong> A link to your Google profile picture</li>
          </ul>
          <p className="mt-4">You can change your name and picture in FitApp. We then store what you chose.</p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.2 Fitness Data</h3>
          <p>
            Signing in doesn't share any fitness data. You choose that separately, by connecting a data source in Data Source Settings: Google Health, WHOOP or Oura. Oura can be connected only while it is switched on in FitApp. If you don't see it in Data Source Settings, it isn't available. FitApp syncs from one data source at a time.
          </p>
          <p className="mt-4">
            For each day, we store:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Steps:</strong> Your step count</li>
            <li><strong>Workouts:</strong> Totals for the day: your Effort, minutes of moderate and vigorous activity, and number of strength sessions. We read the details of each workout to work these out, but don't store them.</li>
            <li><strong>Weight:</strong> The weight you typed in, or the one synced from your data source</li>
            <li><strong>Source:</strong> Where the steps, workouts and weight came from</li>
          </ul>
          <p className="mt-4">
            We also keep the latest weight we saw in your WHOOP or Oura profile, your starting and latest weight in each challenge, and your max heart rate if you set one.
          </p>
          <p className="mt-4">
            When you connect a data source, we ask your age to estimate your max heart rate, as 220 minus your age. We use the result to work out how hard your workouts were for you. You can skip this. Your age stays on your device, and we store only the max heart rate, although your age could be worked out from that estimate. Other participants don't see either.
          </p>
          <p className="mt-4">
            When you connect a data source, we import your last 30 days. After that, we sync when you use the app, and automatically every day while you are in a running challenge. We never read or store your sleep or recovery data.
          </p>
          <p className="mt-4">
            <strong>Google Health.</strong> We ask for these read-only permissions:
          </p>
          <ul className="list-disc pl-6 space-y-2 bg-surface-2 p-4 rounded-xl">
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly</code> - Steps and workouts</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly</code> - Weight and heart rate. We read heart rate only during workouts that come without heart-rate zones, to work out your Effort, and don't store the readings</li>
          </ul>
          <p className="mt-4">
            <strong>WHOOP.</strong> We ask for these permissions:
          </p>
          <ul className="list-disc pl-6 space-y-2 bg-surface-2 p-4 rounded-xl">
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:cycles</code> - Daily step counts</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:workout</code> - Workouts and heart-rate zones</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:body_measurement</code> - The weight in your WHOOP profile. We don't store the other measurements</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">read:profile</code> - Your WHOOP user ID, which we store while you are connected. We don't store the name or email in your WHOOP profile</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">offline</code> - Keeps the connection working without signing in again</li>
          </ul>
          <p className="mt-4">
            <strong>Oura.</strong> We ask for these permissions, and need all four to connect:
          </p>
          <ul className="list-disc pl-6 space-y-2 bg-surface-2 p-4 rounded-xl">
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">personal</code> - The weight in your Oura profile. Oura also sends details such as your age, sex and height, which we don't store</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">daily</code> - Daily step counts. This permission also covers sleep and readiness, which we don't read</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">workout</code> - Workouts, to work out your Effort and strength sessions</li>
            <li><code className="rounded bg-surface-3 px-1.5 py-0.5">heartrate</code> - Heart rate. We read it only during your workouts, to work out your Effort, and when you connect, to check that this permission works. We don't store the readings</li>
          </ul>
          <p className="mt-4">
            Before you connect Oura, we show you what other participants will see and ask you to agree. We store the date you agreed. Oura's day runs from 4am to 4am, so steps you take between midnight and 4am count for the day before.
          </p>
          <p className="mt-4">
            <strong>Google Fit and Fitbit.</strong> These can no longer be connected. If you connected Google Fit before, your steps and weight may keep syncing through the permissions you already gave (<code className="rounded bg-surface-3 px-1.5 py-0.5">fitness.activity.read</code>, <code className="rounded bg-surface-3 px-1.5 py-0.5">fitness.body.read</code>), for as long as Google supports it, until you switch to another data source or delete your Google Fit data. Fitbit's old connection has shut down, so nothing new comes from it. We keep the Google Fit and Fitbit data we already have until you delete it.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.3 Authentication Tokens</h3>
          <p>
            A token is a key that lets FitApp read your data from the source you connected, without knowing your password there. For each connection we store:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Access and refresh tokens, encrypted</li>
            <li>When the access token expires, when you connected, and any problem with the connection</li>
          </ul>
          <p className="mt-4">
            If you switch to another data source, we keep the earlier connection so that you can switch back, until you disconnect it or delete its data. Fitbit tokens are removed when you connect a new source.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.4 Challenge and Social Data</h3>
          <p>
            When you take part in challenges, we store:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Which challenges you are in, and which data source you use in a Points v2 challenge</li>
            <li>Your points, progress and rank</li>
            <li>Your starting weight, latest weight, weight goal (lose or gain) and the percentage you have lost or gained</li>
            <li>A challenge photo, if its Challenge Admin adds one. Anyone who has the link to the photo can open it</li>
          </ul>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.5 Chat Messages and Notifications</h3>
          <p>
            When you use the chat in a challenge, we store:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Messages you send, with the time, your name, user ID and profile picture</li>
            <li>Messages FitApp's bot posts about you, for example when you reach your step goal</li>
          </ul>
          <p className="mt-4">
            If you turn on notifications, we store the address your browser gives us to reach your device.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">2.6 On Your Device and in Our Logs</h3>
          <p>
            The app keeps a copy of some of your data on your device, such as your steps, weight and recent chat, so that it loads faster. Our server also keeps technical logs to find and fix problems. They don't record your steps, weight or points, unless you still sync from Google Fit or Fitbit. Older logs, from before we stopped recording these, can contain them.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">3. How We Use Your Information</h2>
          <p>
            We use your information to:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Run challenges:</strong> Work out your points, rank and weight-loss or weight-gain percentage from your steps, workouts and weight.</li>
            <li><strong>Show your progress:</strong> Show you your own steps, workout totals and weight history</li>
            <li><strong>Show leaderboards and chat:</strong> Show the other participants what is listed in Section 4.1</li>
            <li><strong>Send notifications:</strong> Tell you about chat messages, if you turned notifications on</li>
            <li><strong>Run your account:</strong> Sign you in, and find and fix problems</li>
          </ul>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">4. Data Sharing and Disclosure</h2>
          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.1 With Other Users</h3>
          <p>
            The other participants in your challenges, including the Challenge Admin, can see:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Your name and profile picture</li>
            <li>Your steps for the day</li>
            <li>Your points and rank, and what you earned them for. In a Points v2 challenge, that includes points for Effort, strength sessions and active weeks</li>
            <li>Your weight goal in a Points v2 challenge, and the percentage of weight you have lost or gained toward it. If your weight went the other way, it shows 0%</li>
            <li>That you have weighed in, but not the result</li>
            <li>Your chat messages, and the bot's messages about you</li>
          </ul>
          <p className="mt-4">
            <strong>They never see your actual weight.</strong> That includes the Challenge Admin. Only you see your weights in FitApp, unless you write them in the chat yourself.
          </p>
          <p className="mt-4">
            Your email address and the name of your data source are also sent to the other participants' apps, although the app doesn't show them.
          </p>
          <p className="mt-4">
            People can still see this after a challenge ends. People who aren't in a challenge with you can't see any of it.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.2 With the People Who Run FitApp</h3>
          <p>
            FitApp is a private app for friends and family. The person who runs it, and anyone they trust to help, can technically reach the data stored on the server, including weights. That access is there to keep FitApp working.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.3 With Third-Party Services</h3>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Google:</strong> We use Google for signing in and for the app's font and, if you connect it, Google Health for your fitness data. Google's Privacy Policy applies to your use of these services</li>
            <li><strong>WHOOP:</strong> If you connect WHOOP, we get your fitness data from it. WHOOP's Privacy Policy applies to your use of WHOOP</li>
            <li><strong>Oura:</strong> If you connect Oura, we get your fitness data from it. Oura's Privacy Policy applies to your use of Oura</li>
            <li><strong>Hosting:</strong> FitApp runs on a server that the person who runs it owns, not at a hosting company. Traffic between you and that server passes through Cloudflare</li>
            <li><strong>Notifications:</strong> If you turn them on, they reach you through the notification service of your browser or phone, such as Apple's or Google's. They can include chat messages and the bot's messages about you</li>
          </ul>
          <p className="mt-4">
            We don't send your steps, workouts or weight to Google Health, WHOOP or Oura. We only read from them.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.4 Legal Requirements</h3>
          <p>
            We may disclose your information if required by law or in response to valid requests by public authorities (e.g., a court or government agency).
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">4.5 We Do NOT Sell Your Data</h3>
          <p>
            We do not sell, rent, or trade your personal information or fitness data to third parties for marketing or advertising purposes.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">5. Data Storage and Security</h2>
          <p>
            To protect your information:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>The tokens that give access to your data source are encrypted before we store them. Your steps, workout totals and weights don't have this extra encryption</li>
            <li>Data travels over secure HTTPS connections between your device and FitApp, and between FitApp and your data source</li>
            <li>You have to sign in to see any challenge, and you can only see challenges you are in</li>
          </ul>
          <p className="mt-4">
            No way of sending or storing data is completely secure, so we can't guarantee absolute security.
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">6. Data Retention</h2>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>Fitness data:</strong> Kept until you delete it (see Section 7). Disconnecting a data source or leaving a challenge doesn't delete it</li>
            <li><strong>Challenges and chat:</strong> Kept after the challenge ends, as a record of the results, until the Challenge Admin deletes the challenge</li>
            <li><strong>Account:</strong> Kept until you ask us to delete it (see Section 8)</li>
            <li><strong>Backups:</strong> Data you delete can stay in our backups for up to 14 days. After that, it is gone from them too</li>
            <li><strong>Technical logs:</strong> Deleting your data in the app doesn't remove steps, weights and points that are already in our logs (see Section 2.6)</li>
          </ul>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">7. Your Rights and Choices</h2>
          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">7.1 Delete the Data from One Source</h3>
          <p>
            You can delete what FitApp stored from Google Health, WHOOP, Oura, Google Fit or Fitbit yourself. Go to Data Source Settings and choose &quot;Delete my data&quot; for that source. You see what will be deleted before you confirm. This also works after you disconnected the source.
          </p>
          <p className="mt-4">
            <strong>What is deleted:</strong>
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>The steps and workout totals from that source, also when they are older days that don't say which source they came from</li>
            <li>The weights synced from that source, and copies of them in your profile and challenges</li>
            <li>The connection and its tokens and, for Oura, the record that you agreed to share your data</li>
            <li>The bot's chat messages about your steps, workouts or weight on those days</li>
          </ul>
          <p className="mt-4">
            We also ask the source to end FitApp's access. If that doesn't work, our copy of the tokens is still deleted, and you can remove FitApp in your account there. Google has one permission for Google Health and Google Fit, so while you still use one of them, FitApp stays listed in your Google account.
          </p>
          <p className="mt-4">
            <strong>When you have to wait or leave first:</strong> you can't delete data that a running challenge still uses, because that would change the scores. This applies until the challenge has its official result: when it ends for a Classic challenge, or 48 hours after its last day for Points v2. The app tells you which challenges these are. You don't have to wait: leave the challenge, and you can delete straight away. If you are its Challenge Admin, first make someone else the Challenge Admin, or delete the challenge.
          </p>
          <p className="mt-4">
            <strong>What stays:</strong>
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Weights you typed in, and data from your other sources. For some weights, we can't tell whether you typed them in. You choose whether to delete those too</li>
            <li>Your final points, rank and weight-loss or weight-gain percentage in challenges that are over</li>
            <li>Your own chat messages, the bot's step updates that list everyone, and its messages that you weighed in, left or won</li>
            <li>Copies of the bot's messages on a private chat server that FitApp also runs</li>
            <li>Which data source you used in a Points v2 challenge, and your max heart rate if you set one. You can clear it in Data Source Settings while a data source is connected and no Points v2 challenge you joined is under way</li>
            <li>Copies in backups and technical logs (see Section 6), and on your other devices until the app there loads your data again</li>
          </ul>
          <p className="mt-4">
            If you connect the source again later, we import your last 30 days again, and Oura asks for your agreement again. Google Fit and Fitbit can't be connected again: after you delete their data, we take nothing more from them.
          </p>

          <h3 className="text-lg font-semibold text-ink mt-6 mb-2">7.2 Other Choices</h3>
          <ul className="list-disc pl-6 space-y-2">
            <li><strong>See your data:</strong> Your steps, workout totals and weights are in the app</li>
            <li><strong>Correct your data:</strong> You can change your name and picture, and type in a weight, in the app</li>
            <li><strong>Disconnect your data source:</strong> You can disconnect Google Health, WHOOP or Oura at any time in Data Source Settings, or remove FitApp in your account there. That stops the syncing. FitApp keeps the data it already has, and keeps using it in your challenges, until you delete it</li>
            <li><strong>Leave a challenge:</strong> You can leave until the challenge has its official result. That removes you and your points from its leaderboard. Messages in its chat stay. A Challenge Admin first has to make someone else the Challenge Admin</li>
          </ul>
          <p className="mt-4">
            For anything you can't do in the app, please contact us (see Section 11).
          </p>
        </section>

        <section className="mb-8">
          <h2 className="text-xl font-semibold text-ink mt-8 mb-3 sm:text-2xl">8. Account Deletion</h2>
          <p>
            The app has no button to delete your whole account. Email us at the address in Section 11, and we will delete it by hand:
          </p>
          <ul className="list-disc pl-6 space-y-2">
            <li>Your account information and connections</li>
            <li>Your fitness history</li>
            <li>Your place in challenges that are still running</li>
          </ul>
          <p className="mt-4">
            Your chat messages may be removed or made anonymous, depending on whether the challenge is still running. Backups and technical logs may keep some data for a while, as described in Section 6.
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
            <li>We do not allow humans to read this data, apart from what you share with other participants, unless you have given explicit consent, it is necessary for security purposes, or the law requires it</li>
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

