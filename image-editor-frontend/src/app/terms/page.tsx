import type { Metadata } from 'next'

import LegalPageShell from '@/components/LegalPageShell'

export const metadata: Metadata = {
  title: 'Terms of Service | MidFlow',
  description: 'MidFlow terms of service for public beta access, acceptable use, uploads, credits, and service availability.',
}

export default function TermsPage() {
  return (
    <LegalPageShell
      title="Terms of Service"
      summary="These terms govern your use of MidFlow during our public beta, including account access, uploaded content, credits, and acceptable use."
      lastUpdated="March 30, 2026"
      kind="terms"
    >
      <section className="space-y-3">
        <h2>1. Using MidFlow</h2>
        <p>
          MidFlow is a workflow-based AI media product operated for testing, evaluation, and commercial preparation. By accessing or using MidFlow, you agree to these Terms of Service and to our Privacy Policy.
        </p>
        <p>
          You must be legally able to enter into a binding agreement and you are responsible for activity that occurs through your account.
        </p>
      </section>

      <section className="space-y-3">
        <h2>2. Public beta status</h2>
        <p>
          MidFlow is currently offered as a public beta. Features may change, be interrupted, or be removed without notice. We may add, modify, suspend, or discontinue capabilities, limits, storage behavior, pricing, or integrations as the product evolves.
        </p>
        <p>
          Beta access does not guarantee uninterrupted availability, backward compatibility, or permanent retention of generated outputs, workflows, or uploaded media.
        </p>
      </section>

      <section className="space-y-3">
        <h2>3. Accounts and access</h2>
        <p>
          You may need an account to access some features. You agree to provide accurate information, keep your credentials secure, and notify us if you believe your account has been compromised.
        </p>
        <p>
          We may suspend or restrict access if we detect abuse, fraud, excessive automated usage, illegal activity, or conduct that creates risk for MidFlow, its infrastructure, or other users.
        </p>
      </section>

      <section className="space-y-3">
        <h2>4. Your content</h2>
        <p>
          You retain ownership of the content you upload to MidFlow, subject to the rights needed for us and our subprocessors to store, process, transmit, transform, and return that content to you as part of operating the service.
        </p>
        <p>
          You represent that you have the rights, permissions, and legal basis necessary to upload, process, edit, and generate outputs from your content.
        </p>
      </section>

      <section className="space-y-3">
        <h2>5. Acceptable use</h2>
        <p>You may not use MidFlow to:</p>
        <ul className="list-disc space-y-2 pl-6">
          <li>upload or process content you do not have the right to use</li>
          <li>infringe intellectual property, privacy, or publicity rights</li>
          <li>create, distribute, or facilitate illegal, abusive, fraudulent, or harmful content</li>
          <li>probe, overload, reverse engineer, bypass, or interfere with the security or stability of the service</li>
          <li>attempt unauthorized access to accounts, data, internal tools, or infrastructure</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2>6. AI outputs and third-party services</h2>
        <p>
          MidFlow may rely on third-party infrastructure and model providers to authenticate users, store media, run workflow steps, process payments, and generate outputs. Output quality, latency, and availability may depend on those providers.
        </p>
        <p>
          AI-generated outputs can be inaccurate, incomplete, or unsuitable for sensitive or regulated use cases. You are responsible for reviewing outputs before relying on or distributing them.
        </p>
      </section>

      <section className="space-y-3">
        <h2>7. Credits, plans, and billing</h2>
        <p>
          Some MidFlow features may use credits, usage limits, or paid plans. We may adjust limits, plan entitlements, pricing, feature access, and promotional allowances over time, including during beta.
        </p>
        <p>
          If paid features are offered, additional billing terms, checkout flows, and refund rules may apply at the point of purchase.
        </p>
      </section>

      <section className="space-y-3">
        <h2>8. Service availability and data retention</h2>
        <p>
          We do not guarantee that MidFlow will always be available, secure, or error-free. We may delete inactive beta data, cached assets, temporary files, or unsupported content as part of maintenance, security, or storage management.
        </p>
        <p>
          You should keep your own copies of important source files, workflows, and outputs.
        </p>
      </section>

      <section className="space-y-3">
        <h2>9. Termination</h2>
        <p>
          You may stop using MidFlow at any time. We may suspend or terminate access if you violate these terms, create risk to the platform, or if we discontinue the service or a beta program.
        </p>
      </section>

      <section className="space-y-3">
        <h2>10. Disclaimers and liability</h2>
        <p>
          MidFlow is provided on an “as is” and “as available” basis to the fullest extent permitted by law. We disclaim warranties of merchantability, fitness for a particular purpose, non-infringement, and uninterrupted availability.
        </p>
        <p>
          To the fullest extent permitted by law, MidFlow and its operators will not be liable for indirect, incidental, special, consequential, exemplary, or lost-profit damages arising from or related to your use of the service.
        </p>
      </section>

      <section className="space-y-3">
        <h2>11. Changes and contact</h2>
        <p>
          We may update these terms from time to time. Continued use of MidFlow after updated terms become effective means you accept the revised terms.
        </p>
        <p>
          Questions about these terms can be sent to <a href="mailto:founder@midflow.ai">founder@midflow.ai</a>.
        </p>
      </section>
    </LegalPageShell>
  )
}
