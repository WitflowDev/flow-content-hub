import type { Metadata } from 'next'
import { LegalPage } from '@/components/screens/LegalPage'

export const metadata: Metadata = {
  title: 'Privacy Policy — Flow Content Hub',
  description: 'How Flow Productions collects, uses, and protects account, media, and scheduling data in Flow Content Hub.',
}

export default function PrivacyPage() {
  return (
    <LegalPage
      eyebrow="LEGAL"
      title="Privacy Policy"
      lead="How Flow Content Hub handles account authentication, private client media, and Content Day scheduling."
      updatedAt="4 December 2026"
      current="privacy"
    >
      <section className="legal-section">
        <h2>1. Overview</h2>
        <p>
          Flow Content Hub is a private client platform operated by Flow Productions for delivering brand photography,
          video, campaign assets, and Content Day scheduling. This policy explains what data we process and how it is
          protected.
        </p>
      </section>

      <section className="legal-section">
        <h2>2. Authentication &amp; Account Data (Firebase Auth)</h2>
        <p>
          We use Firebase Authentication and Firestore to manage authorised client accounts and workspace access. When you
          sign in, we process your email address, display name, workspace role, and secure session cookies strictly to
          verify your identity, maintain your session, and restrict access to your brand library.
        </p>
      </section>

      <section className="legal-section">
        <h2>3. Private Media Storage (Google Drive)</h2>
        <p>
          Client photos, videos, covers, and campaign files delivered through Flow Content Hub are stored privately in
          Google Drive. The application accesses Google Drive through Google APIs solely to organise collections,
          display previews, and allow authorised users to download their delivered media.
        </p>
      </section>

      <section className="legal-section">
        <h2>4. Content Day Scheduling (Google Calendar)</h2>
        <p>
          When you check availability or request a Content Day, we use Google Calendar to verify open production dates
          and record confirmed bookings, together with the contact details and plan information you submit in the booking
          form.
        </p>
      </section>

      <section className="legal-section">
        <h2>5. No Sale of Personal Data</h2>
        <p>
          Flow Productions does not sell, rent, or trade your personal data or private media to third parties. Information
          is shared only with essential infrastructure providers—specifically Google Cloud, Google Workspace APIs, and
          Firebase—strictly as needed to operate the platform.
        </p>
      </section>

      <section className="legal-section">
        <h2>6. Security, Retention &amp; Your Rights</h2>
        <p>
          We apply technical and organisational safeguards, including authenticated session cookies and role-based access
          controls, to protect your account and files. You may request access to, correction of, or deletion of your
          account information at any time.
        </p>
      </section>

      <section className="legal-section">
        <h2>7. Contact</h2>
        <p>
          For any privacy questions or data requests, please contact us at{' '}
          <a href="mailto:geral.productionsflow@gmail.com">geral.productionsflow@gmail.com</a>.
        </p>
      </section>
    </LegalPage>
  )
}
