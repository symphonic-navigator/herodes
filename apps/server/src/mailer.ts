// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Code mails over the tenant's SMTP server (spec 5.2). One transport per
// tenant, built from the URL in the environment. Plain text only; nodemailer's
// own logger stays off, and a failure surfaces only as an error the flow turns
// into "we couldn't send the code" (its message is never printed).

import type { Mailer, Tenant } from '@herodes/core';
import { createTransport, type Transporter } from 'nodemailer';

export function smtpMailers(): (tenant: Tenant) => Mailer {
  const transports = new Map<string, Transporter>();
  return (tenant) => {
    let t = transports.get(tenant.id);
    if (!t) {
      t = createTransport({
        url: tenant.config.smtpUrl,
        logger: false,
        debug: false,
        // Codes never travel in clear: smtp:// must upgrade with STARTTLS. Only a
        // local mail catcher may opt out with `?requireTLS=false` in the URL.
        requireTLS: true,
        // A hanging server must not hold the person's request for minutes.
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });
      transports.set(tenant.id, t);
    }
    const transport = t;
    return {
      async send(to, subject, text) {
        await transport.sendMail({
          from: tenant.config.smtp.from,
          // An address object, never a string a mail library would parse as a list.
          to: { name: '', address: to },
          subject,
          text,
          disableUrlAccess: true,
          disableFileAccess: true,
        });
      },
    };
  };
}

/** An outbox in memory, for tests. */
export interface SentMail {
  tenant: string;
  to: string;
  subject: string;
  text: string;
}

export function memoryMailers(outbox: SentMail[], fail?: () => boolean) {
  return (tenant: Tenant): Mailer => ({
    async send(to, subject, text) {
      if (fail?.()) throw new Error('mail refused');
      outbox.push({ tenant: tenant.id, to, subject, text });
    },
  });
}
