# Herodes — copy draft

Status: draft accepted by Chris on 2026-12-06; final polish before the first release. The variant is chosen per app in Herodes (see PROJECT-BRIEF.md 3.6).

Placeholders: `{product}`, `{operator}`, `{regulation}` (required per tenant, see below), `{feedback_url}` (optional).

`{regulation}` is required per tenant and ships without a default: the page only works if it names the rule that actually binds the operator. Snippets in the docs, for example, for EU operators until the KIDS Act is adopted: "EU rules on protecting minors online: the Digital Services Act and the proposed EU KIDS Act, which explicitly covers small providers". Operators elsewhere name their own law (UK Online Safety Act, Australia's social media minimum age, US state laws).

## Blocking page — `MALICIOUS_COMPLIANCE: true`

**Adults only. Not because of what's here.**

There is nothing in {product} that could harm anyone under 18.

But under {regulation}, offering a service to minors brings duties that a small provider cannot carry: risk assessments, age-appropriate design, separate defaults and safeguards for every age group. We would gladly offer {product} to everyone. We cannot afford to.

So {product} is for adults only, and we ask you to confirm your age once.

If you think that is absurd, so do we. *(optional, if `{feedback_url}` is set:)* [Tell the people who made the rule.]({feedback_url})

[Confirm my age]

## Blocking page — `MALICIOUS_COMPLIANCE: false`

**Adults only.**

{product} contains content or features that are restricted to adults. Under {regulation}, we have to confirm your age before you continue.

We do not offer a separate version for younger users. Building and running one safely is more than a small provider can do.

[Confirm my age]

## Shared footer (both variants)

How this works: you go to {operator}'s age check once. It tells {product} only "confirmed" or "not confirmed". It does not keep your date of birth, documents or photos.

## Hosted pages

### Email
**Confirm your age for {product}**
Enter your email address. We'll send you a code.
We use your address only to remember the result, so you don't have to do this again.
[Send code]

### Code
**Check your inbox**
We sent a six-digit code to {email}. It is valid for 10 minutes.
[Confirm] · Didn't get it? [Send again]

### Method choice
**How would you like to confirm your age?**
Pick one. Each shows us only whether you are 18 or older.
- EU Digital Identity Wallet — *uses your wallet app*
- EU age verification app
- {provider} — *check with an ID document or a selfie, handled by {provider}*

### Wallet (desktop default)
**Scan with your wallet app**
[QR code]
Wallet on this device? [Open wallet]

### Wallet (phone default)
**Open your wallet app**
[Open wallet]
Wallet on another device? [Show QR code]

### Waiting
**Waiting for {provider}…**
You can close this tab once you're done there; we'll take you back to {product}.

### Confirmed
**Done.** Taking you back to {product}…

### Not confirmed
**We couldn't confirm that you are 18 or older.**
You can try again in 24 hours.

### Technical failure / aborted
**That didn't work.**
Nothing was saved. [Try again] or [choose another method]

### Paid methods unavailable (cost cap reached)
*(no extra page; the paid methods are simply not listed)*

### Delete my record
**Delete your age confirmation**
Enter your email address and confirm with a code. We'll delete what we stored about it. If you use {product} again, you'll need to confirm your age again.
[Send code] → **Deleted.**
