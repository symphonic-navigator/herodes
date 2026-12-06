# Herodes — copy draft

Status: draft accepted by Chris on 2026-12-06; final polish before the first release. The variant is chosen per app in Herodes (see PROJECT-BRIEF.md 3.6).

Placeholders: `{product}`, `{operator}`, `{regulation}` (required per tenant, see below), `{complaint_contact}` (required per tenant, see `docs/spec.md` 7.3), `{feedback_url}` (optional).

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

## Footer links (every hosted page)

[Privacy] · [Imprint] · [Delete my age confirmation]
*(Added in milestone 11 after the second blue-team review, for GDPR Art. 13: the email page collects an address, so the operator's privacy notice must be one click away. "Privacy" links the tenant's `privacyUrl` (required), "Imprint" its `imprintUrl` (only when set), "Delete my age confirmation" the tenant's deletion page (left out on the deletion pages themselves). All open in a new tab, so a running check is not lost.)*

## Hosted pages

### Email
**Confirm your age for {product}**
Enter your email address. We'll send you a code.
We use your address only to remember the result, so you don't have to do this again.
[Send code]

*(with `confirm_email` from the app: the address is shown read-only and cannot be changed)*

### Code
**Check your inbox**
We sent a six-digit code to {email}. It is valid for 10 minutes.
[Confirm] · Didn't get it? [Send again] · [Use another address] *(not with `confirm_email`)*

### Email and code notices
Shown above the field on the email or code page:
- Please enter a valid email address.
- We couldn't send the code. Please try again in a moment.
- We have sent you enough codes for now. Please use the last one.
- That code isn't right. Please check it and try again.
- This code has expired. Send a new one.
- Too many wrong tries. Send a new code.
- We have sent you enough codes for this check. Go back and try again later. *(all codes used, none pending)*
- We have sent you enough codes for now. Please try again later. *(deletion page: all codes of this deletion used; it has no Back link)*
- We can't send more codes right now. Please try again in an hour. *(the per-address or per-client code limit of spec 5.1, across all checks and deletions; one notice for both, so it does not say which)*

### Code mail
Plain text, from the tenant's SMTP sender; no links, no tracking (spec 5.2).

Subject: Your code for {product}

    Your code to confirm your age for {product} is:

        {code}

    It is valid for 10 minutes.

    If you did not ask for this code, you can ignore this mail.

    {operator}

### Method choice
**How would you like to confirm your age?**
Pick one. Each shows us only whether you are 18 or older.
- EU Digital Identity Wallet — *uses your wallet app*
- EU age verification app
- {provider} — *check with an ID document or a selfie, handled by {provider}*

*(per method of the commercial drivers, `{provider}` is Yoti or Didit:)*
- {provider} — *check with the Yoti app, handled by Yoti* (`yoti:digital-id`)
- {provider} — *check with a selfie, handled by {provider}* (`yoti:age-estimation`, `didit:age-estimation`)
- {provider} — *check with an ID document, handled by {provider}* (`yoti:id-document`, `didit:id-document`)

*(when the profile has a fallback, below the list:)*
**Other ways to confirm your age** — no EU age verification app or wallet? 
- {provider} — *check with an ID document, handled by {provider}*

### Wallet (desktop default)
**Scan with your wallet app**
[QR code]
Wallet on this device? [Open wallet]

### Wallet (phone default)
**Open your wallet app**
[Open wallet]
Wallet on another device? [Show QR code]

*(Both: page title "Confirm your age"; the QR code is read aloud as "QR code for your wallet app"; "Back to {product}" below. The page moves on by itself once the wallet has answered.)*

### Hand-over to another site
**Taking you to {provider}…**
[Continue to {provider}] *(moves on by itself; the link is for browsers that don't)*

### Waiting
**Waiting for {provider}…**
You can close this tab once you're done there; we'll take you back to {product}.

### Confirmed
**Done.** Taking you back to {product}…
*(not shown in v1: a confirmed flow sends the browser back at once with a 303, spec 3.2)*

### Not confirmed
**We couldn't confirm that you are 18 or older.**
You can try again in 24 hours.
If you think this is wrong, contact {operator}: {complaint_contact}.
[Back to {product}]

### No method available (cost cap reached and no free method)
**We can't check your age right now.**
Please try again tomorrow. If this keeps happening, contact {operator}: {complaint_contact}.
[Back to {product}]

### Busy
**Too many people at once.**
Please try again in a minute.

### Too many requests (rate limit, spec 5.1)
**Too many requests.**
Please wait a few minutes and try again.
*(HTTP 429; a static page with no link and no detail)*

### Link no longer valid
**This link has expired.**
Go back to {product} and start again.
*(When {product} is not known, for an unknown request link: "Go back to where you came from and start again.")*
*(No link: without a valid request we do not know where to send you.)*

### Timed out (flow idle 15 minutes or older than 30)
**This took too long.**
Nothing was saved.
[Back to {product}] *(ends the check; {product} is told "not confirmed", DAC 6)*

### On every page of a running flow
[Back to {product}] *(ends the check; {product} is told "not confirmed")*

### Technical failure / aborted
**That didn't work.**
Nothing was saved. [Try again] or [choose another method] · [Back to {product}]

### Paid methods unavailable (cost cap reached)
*(no extra page; the paid methods are simply not listed. If nothing is left, see "No method available".)*

### Delete my record
**Delete your age confirmation**
Enter your email address and confirm with a code. We'll delete what we stored about it. If you come back, you'll need to confirm your age again.
[Send code] → *(Code page as above, button [Delete])* → **Deleted.**
*(The page is per tenant and outside any flow, so it names no {product}: milestone 7 changed "If you use {product} again" to "If you come back". "Deleted." shows whether or not anything was stored.)*

### Deletion code mail
Subject: Your code to delete your age confirmation

    Your code to delete your age confirmation with {operator} is:

        {code}

    It is valid for 10 minutes.

    If you did not ask for this code, you can ignore this mail. Nothing will be deleted.

    {operator}
