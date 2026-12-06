// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The text of every hosted page, verbatim from docs/copy.md. Change the copy
// there first, then here. No text names this service (CLAUDE.md rule 10).

import type { EmailNotice } from '@herodes/core';

export interface CopyVars {
  product: string;
  operator: string;
  regulation: string;
}

export const COPY = {
  blocking: {
    malicious: {
      title: 'Adults only',
      heading: "Adults only. Not because of what's here.",
      body: (v: CopyVars) => [
        `There is nothing in ${v.product} that could harm anyone under 18.`,
        `But under ${v.regulation}, offering a service to minors brings duties that a small provider cannot carry: risk assessments, age-appropriate design, separate defaults and safeguards for every age group. We would gladly offer ${v.product} to everyone. We cannot afford to.`,
        `So ${v.product} is for adults only, and we ask you to confirm your age once.`,
      ],
      absurd: 'If you think that is absurd, so do we.',
      feedback: 'Tell the people who made the rule.',
    },
    restricted: {
      title: 'Adults only',
      heading: 'Adults only.',
      body: (v: CopyVars) => [
        `${v.product} contains content or features that are restricted to adults. Under ${v.regulation}, we have to confirm your age before you continue.`,
        'We do not offer a separate version for younger users. Building and running one safely is more than a small provider can do.',
      ],
    },
    confirm: 'Confirm my age',
    footer: (v: CopyVars) =>
      `How this works: you go to ${v.operator}'s age check once. It tells ${v.product} only "confirmed" or "not confirmed". It does not keep your date of birth, documents or photos.`,
  },
  footerLinks: {
    privacy: 'Privacy',
    imprint: 'Imprint',
    delete: 'Delete my age confirmation',
  },
  email: {
    title: 'Confirm your age',
    heading: (product: string) => `Confirm your age for ${product}`,
    intro: "Enter your email address. We'll send you a code.",
    why: "We use your address only to remember the result, so you don't have to do this again.",
    label: 'Email address',
    send: 'Send code',
  },
  code: {
    title: 'Check your inbox',
    heading: 'Check your inbox',
    sent: (email: string) => `We sent a six-digit code to ${email}. It is valid for 10 minutes.`,
    label: 'Code',
    confirm: 'Confirm',
    notReceived: "Didn't get it?",
    resend: 'Send again',
    otherAddress: 'Use another address',
  },
  notices: {
    invalid_address: 'Please enter a valid email address.',
    send_failed: "We couldn't send the code. Please try again in a moment.",
    too_many_codes: 'We have sent you enough codes for now. Please use the last one.',
    wrong_code: "That code isn't right. Please check it and try again.",
    expired_code: 'This code has expired. Send a new one.',
    exhausted: 'Too many wrong tries. Send a new code.',
    codes_used_up: 'We have sent you enough codes for this check. Go back and try again later.',
    delete_codes_used_up: 'We have sent you enough codes for now. Please try again later.',
    rate_limited: "We can't send more codes right now. Please try again in an hour.",
  } satisfies Record<EmailNotice, string>,
  methods: {
    title: 'Confirm your age',
    heading: 'How would you like to confirm your age?',
    intro: 'Pick one. Each shows us only whether you are 18 or older.',
    otherHeading: 'Other ways to confirm your age',
    otherIntro: 'No EU age verification app or wallet?',
  },
  handover: {
    title: 'Continue',
    heading: (provider: string) => `Taking you to ${provider}…`,
    link: (provider: string) => `Continue to ${provider}`,
  },
  wallet: {
    title: 'Confirm your age',
    desktopHeading: 'Scan with your wallet app',
    thisDevice: 'Wallet on this device?',
    open: 'Open wallet',
    phoneHeading: 'Open your wallet app',
    otherDevice: 'Wallet on another device?',
    showQr: 'Show QR code',
    qrLabel: 'QR code for your wallet app',
  },
  waiting: {
    title: 'Waiting',
    heading: (provider: string) => `Waiting for ${provider}…`,
    body: (product: string) =>
      `You can close this tab once you're done there; we'll take you back to ${product}.`,
  },
  notConfirmed: {
    title: 'Not confirmed',
    heading: "We couldn't confirm that you are 18 or older.",
    retry: 'You can try again in 24 hours.',
    contact: (operator: string) => `If you think this is wrong, contact ${operator}: `,
  },
  noMethod: {
    title: 'Try again tomorrow',
    heading: "We can't check your age right now.",
    body: (operator: string) =>
      `Please try again tomorrow. If this keeps happening, contact ${operator}: `,
  },
  slowDown: {
    title: 'Too many requests',
    heading: 'Too many requests.',
    body: 'Please wait a few minutes and try again.',
  },
  delete: {
    title: 'Delete your age confirmation',
    heading: 'Delete your age confirmation',
    intro:
      "Enter your email address and confirm with a code. We'll delete what we stored about it. If you come back, you'll need to confirm your age again.",
    send: 'Send code',
    confirm: 'Delete',
    doneTitle: 'Deleted',
    done: 'Deleted.',
  },
  busy: {
    title: 'Too many people at once',
    heading: 'Too many people at once.',
    body: 'Please try again in a minute.',
  },
  invalidLink: {
    title: 'This link has expired',
    heading: 'This link has expired.',
    body: (product: string | null) =>
      product
        ? `Go back to ${product} and start again.`
        : 'Go back to where you came from and start again.',
  },
  timeout: {
    title: 'This took too long',
    heading: 'This took too long.',
    body: 'Nothing was saved.',
  },
  failed: {
    title: "That didn't work",
    heading: "That didn't work.",
    body: 'Nothing was saved.',
    retry: 'Try again',
    another: 'Choose another method',
  },
  back: (product: string) => `Back to ${product}`,
  /** When no product is known (an unknown request link). */
  someProduct: 'the app',
} as const;
