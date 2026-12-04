import type { Metadata } from 'next'
import { LegalPage } from '@/components/screens/LegalPage'

export const metadata: Metadata = {
  title: 'Terms of Service — Flow Content Hub',
  description: 'Terms governing authorised client accounts, media ownership, share links, and service use on Flow Content Hub.',
}

export default function TermsPage() {
  return (
    <LegalPage
      eyebrow="LEGAL"
      title="Terms of Service"
      lead="Terms governing authorised access, content ownership, share links, and use of Flow Content Hub."
      updatedAt="4 December 2026"
      current="terms"
    >
      <section className="legal-section">
        <h2>1. Acceptance &amp; Service Scope</h2>
        <p>
          By accessing or using Flow Content Hub, you agree to these Terms of Service. Flow Content Hub is operated by
          Flow Productions to provide authorised clients with a private media library, collection organisation, and Content
          Day scheduling.
        </p>
      </section>

      <section className="legal-section">
        <h2>2. Authorised Use of Client Accounts</h2>
        <p>
          Client accounts are provisioned for authorised client representatives and team members. When using your account,
          you agree to:
        </p>
        <ul>
          <li>Keep your login credentials confidential and notify us promptly of any unauthorised access.</li>
          <li>Use the platform solely for legitimate business purposes related to your Flow Productions projects.</li>
          <li>
            Refrain from attempting to bypass access controls, probe other workspaces, or run automated scraping or
            abusive traffic against the service.
          </li>
        </ul>
      </section>

      <section className="legal-section">
        <h2>3. Ownership of Content &amp; Media</h2>
        <p>
          Clients retain ownership or the agreed commercial usage rights to their brand assets and delivered photography,
          video, and post materials as defined in their agreement with Flow Productions. Flow Productions retains all
          intellectual property rights in the Flow Content Hub software, interface, branding, and usage guides.
        </p>
      </section>

      <section className="legal-section">
        <h2>4. Share Links</h2>
        <p>
          Authorised users may generate share links to grant temporary or external access to specific files or
          collections. Anyone who possesses an active share link can view and download the shared items until the link is
          revoked or expires. You are responsible for managing who receives your share links.
        </p>
      </section>

      <section className="legal-section">
        <h2>5. Availability &amp; Limitation of Liability</h2>
        <p>
          Flow Content Hub is provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis. While we aim for
          reliable access, uninterrupted operation is not guaranteed. To the maximum extent permitted by applicable law,
          Flow Productions is not liable for indirect, incidental, or consequential damages, or for service interruptions
          caused by third-party infrastructure providers such as Google Drive, Google Calendar, or Firebase.
        </p>
      </section>

      <section className="legal-section">
        <h2>6. Changes &amp; Contact</h2>
        <p>
          We may update these Terms of Service as Flow Content Hub evolves. If you have questions about these terms,
          contact us at <a href="mailto:geral.productionsflow@gmail.com">geral.productionsflow@gmail.com</a>.
        </p>
      </section>
    </LegalPage>
  )
}
