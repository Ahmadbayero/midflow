import type { Metadata } from 'next'

import LegalPageShell from '@/components/LegalPageShell'

export const metadata: Metadata = {
  title: 'Privacy Policy | MidFlow',
  description: 'How MidFlow collects, uses, stores, and protects account data, uploaded media, generated outputs, and service analytics.',
}

export default function PrivacyPage() {
  return (
    <LegalPageShell
      title="Privacy Policy"
      summary="This policy explains what information MidFlow collects, how we use it, and how we handle your media, account data, and service activity during our public beta."
      lastUpdated="March 30, 2026"
      kind="privacy"
    >
      <section className="space-y-3">
        <h2>1. Information we collect</h2>
        <p>We may collect the following categories of information when you use MidFlow:</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>account details such as email address, authentication identifiers, and login session metadata</li>
          <li>workflow data such as saved workflows, prompts, configuration, templates used, and usage history</li>
          <li>uploaded content such as images, videos, masks, previews, and generated outputs</li>
          <li>technical data such as IP address, browser type, device information, request logs, error logs, and security telemetry</li>
          <li>billing or transaction details if paid features or credit purchases are offered</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2>2. How we use information</h2>
        <p>We use information to:</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>provide authentication, workflow execution, media storage, and generated outputs</li>
          <li>operate, maintain, secure, debug, and improve MidFlow</li>
          <li>enforce product limits, prevent abuse, and investigate fraud or policy violations</li>
          <li>communicate service updates, account issues, legal notices, and support responses</li>
          <li>measure usage, reliability, and product performance during beta</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2>3. Uploaded media and generated content</h2>
        <p>
          MidFlow processes media and workflow inputs you provide in order to perform edits, automation, generation, and preview rendering. Depending on the workflow, files and metadata may be stored temporarily or persistently so you can reopen projects and access results.
        </p>
        <p>
          You should not upload content unless you have the rights and lawful basis to do so. You should also avoid submitting highly sensitive personal information unless you are comfortable with that data being processed by MidFlow and its service providers.
        </p>
      </section>

      <section className="space-y-3">
        <h2>4. Third-party providers</h2>
        <p>
          We use third-party providers to support core platform functionality, which may include authentication, database and storage services, payment processing, infrastructure hosting, analytics, logging, and AI or media model execution.
        </p>
        <p>
          Those providers may process relevant information on our behalf to deliver the service. Their own terms and privacy policies may also apply to the portions of the service they operate.
        </p>
      </section>

      <section className="space-y-3">
        <h2>5. Cookies and session technologies</h2>
        <p>
          MidFlow may use cookies, local storage, and similar technologies to keep you signed in, preserve product state, remember interface preferences, and support security or anti-abuse controls.
        </p>
      </section>

      <section className="space-y-3">
        <h2>6. Sharing of information</h2>
        <p>
          We do not sell your personal information. We may share information with service providers, professional advisors, law enforcement, regulators, or transaction counterparties when reasonably necessary to operate MidFlow, comply with law, protect rights, or prevent abuse or harm.
        </p>
      </section>

      <section className="space-y-3">
        <h2>7. Retention</h2>
        <p>
          We retain information for as long as reasonably necessary to operate the service, comply with legal obligations, resolve disputes, enforce agreements, and maintain platform security. During beta, retention periods may change as the product evolves.
        </p>
        <p>
          Temporary media, cached previews, logs, and inactive data may be deleted without separate notice as part of storage management, maintenance, or security operations.
        </p>
      </section>

      <section className="space-y-3">
        <h2>8. Security</h2>
        <p>
          We use reasonable administrative, technical, and organizational measures to protect information. No system is completely secure, and we cannot guarantee absolute security of data transmitted to or stored by MidFlow.
        </p>
      </section>

      <section className="space-y-3">
        <h2>9. Your choices</h2>
        <p>
          You may be able to access, update, or delete certain account information through the product. You can also contact us regarding account, privacy, or data questions. We may need to retain some information for legal, security, or operational reasons.
        </p>
      </section>

      <section className="space-y-3">
        <h2>10. International use</h2>
        <p>
          MidFlow and its providers may process information in countries other than your own. By using MidFlow, you understand that your information may be transferred to and processed in other jurisdictions.
        </p>
      </section>

      <section className="space-y-3">
        <h2>11. Changes and contact</h2>
        <p>
          We may update this Privacy Policy from time to time. When we do, we will update the effective date above.
        </p>
        <p>
          For privacy questions or requests, contact <a href="mailto:founder@midflow.ai">founder@midflow.ai</a>.
        </p>
      </section>
    </LegalPageShell>
  )
}
