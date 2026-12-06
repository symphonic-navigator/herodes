# Spike 1D: Double-blind verification and the KIDS Act text

Checked 2026-12-06 · Plan milestone 1, spike 1D · Spec 10, 13.4, 13.6. Not legal advice.

## Result

- **KIDS Act:** the operative articles are still not readable. EUR-Lex serves the proposal's memorandum and recitals (to about recital 70) but no article text, from both the `TXT` and `TXT/HTML` views. The Parliament's Legislative Observatory shows the proposal of 17 September 2026 referred to IMCO (lead) on 22 October 2026, "Awaiting committee decision", no rapporteur yet, no Council general approach. Spec 10 stands as written; its statements on Art. 28(3) and 29 still rest on the recitals and the three commentaries.
- **Double-blind** is a hard requirement in **France** (Arcom, at least one double-anonymity option for porn services, in force since spring 2025) and **Italy** (AGCOM 96/25, porn services on AGCOM's list, in force since 12 November 2025, for operators in other Member States since about 31 January 2026). No other jurisdiction checked requires it. The EU AV blueprint is designed to it.
- **For Herodes:** `eudi:av-app` satisfies double-blind by design; `eudi:wallet` probably; `yoti:*` only with Yoti's `double_blind` session option; `didit:*` not as documented. One Italian rule cuts against a Herodes feature (records of past confirmations); see "What it means".

## KIDS Act (COM(2026) 681, 2026/0286(COD))

| Source | Loaded | Article text |
|---|---|---|
| [EUR-Lex TXT](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:52026PC0681) | yes (copy of 2026-11-12) | no: memorandum and recitals only |
| [EUR-Lex TXT/HTML](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:52026PC0681) | yes (copy of 2026-10-03) | no: memorandum and recitals to about 70 |
| [EUR-Lex procedure](https://eur-lex.europa.eu/procedure/EN/2026_286) | yes | empty page shell |
| [OEIL procedure file](https://oeil.europarl.europa.eu/oeil/en/procedure-file?reference=2026%2F0286%28COD%29) | yes (copy of 2026-10-26) | status only |

What the readable memorandum says about the articles, consistent with spec 10: Art. 6, no autonomous accounts below 15; Art. 8, derogation for a user who "is an adult, making use of age assurance in accordance with Chapter V"; Art. 27, "self-declaration is not sufficient"; Art. 28, "specific rules for data protection in age assurance"; Art. 32, existing accounts only where the provider lacks "a high degree of confidence". The words "zero knowledge proof" appear in recitals 51 and 53 per the page summaries, not in readable article text. Art. 43 (application date) was not found.

Next check: when IMCO adopts a report or the Council a general approach, and before each release (spec 13.6). A PDF of the proposal from the Commission's register or a Council document may be readable where EUR-Lex HTML is not; this spike did not find one.

## Double-blind by jurisdiction

"Double-blind" (double anonymat, doppio anonimato) means two separations: the site learns only "of age", never who; the provider of the proof of age never learns which site is visited.

| Jurisdiction | Requirement | Scope and date | Who may provide it |
|---|---|---|---|
| **France** | Arcom référentiel of 9 Oct 2024 (SREN law, loi 2024-449): users "devront se voir proposer au moins un dispositif de vérification de l'âge ... conforme aux standards de protection de la vie privée en « double anonymat »", usable by "une large majorité" of users. Bank card only transitionally. | Services distributing pornographic content; in force six months after publication (about April 2025). Sites stay free to offer other methods besides. | Third parties; the verification provider must be "indépendant juridiquement et techniquement" of the site; wallets ("portefeuilles numériques") named as one mechanism. |
| **Italy** | AGCOM delibera 96/25/CONS, Allegato A, "riservatezza rafforzata": the proof provider must not learn the site, and the system "non deve consentire ai soggetti mirati interessati di riconoscere un utente che ha già utilizzato il sistema". SPID alone does not conform. Biometric face matching and estimation from browsing history are excluded. | Porn sites and video-sharing platforms on AGCOM's list; from 12 Nov 2025; operators in other Member States three months after the list (about 31 Jan 2026). "Altamente raccomandate" for other harmful content. Enforced by DNS blocking (171/26/CONS, July 2026, against a foreign non-porn-branded site). | Independent third parties expected; wallet apps accepted. |
| **EU (blueprint)** | Not law. The AV blueprint is built for double-blind: single-use attestations in batches, verified without contacting the issuer. | — | EU app, national wallets |
| UK, Germany, Austria, Spain, others | No double-blind requirement found in the sources read. Not exhaustively checked. | — | — |

## How Herodes' methods fare

| Method | Site learns identity? | Proof provider learns site? | Double-blind |
|---|---|---|---|
| `eudi:av-app` | No (one attribute) | No (offline attestation, no issuer call) | **Yes** |
| `eudi:wallet` | No (only `age_over_18` requested) | No for mdoc presentation | Probably; depends on the national wallet |
| `yoti:digital-id`, `yoti:age-estimation` | No (threshold only) | Yes by default; Yoti offers `double_blind` on the session | Only with `double_blind: true` (Task 10.1 sets it) |
| `didit:*` | No (ISO 27566-1 template) | Yes (the session is the operator's) | No as documented |

## What it means for Herodes

1. **Methods:** add a `doubleBlind` field to the method descriptor (spec 6.1) and a profile switch `doubleBlindOnly`, like `zkpOnly`; an example profile `fr-it` for porn services in France and Italy lists only double-blind methods. Yoti's driver sets `double_blind: true` when the profile asks for it. Small spec change; it can go into milestone 5's config work.
2. **Independence:** Arcom and AGCOM want the verification provider independent of the site. A self-hosted Herodes is run by the site operator, so for those two regimes Herodes is the site's verifier, and the independence has to come from the proof provider (EU app, wallet, Yoti). This is the blueprint model and is what the référentiel's "prestataires de génération de preuve d'âge" covers, but it is a reading, not a ruling.
3. **Italian "no recognition" rule versus stored confirmations:** Herodes keeps a record that a subject (email or account) was confirmed, so the person is not asked again (spec 4.3). Under AGCOM 96/25 a porn service must not be able to recognise someone who used the age system before. Herodes' record is keyed by the operator's own subject and released only as one bit, so it does not give the site a new identifier; but a conservative reading for Italian porn services would turn records off (verify every time). Proposal: a per-app `rememberConfirmations: false` option, documented for that case; the default stays as specified.

## Decision for Chris

None required now. Points 1 and 3 are additions the plan can absorb when the configuration is built (milestone 5); they are listed in the summary to Chris so he can veto them.

## Sources

Arcom: [référentiel page](https://www.arcom.fr/se-documenter/espace-juridique/textes-juridiques/referentiel-technique-sur-la-verification-de-lage-pour-la-protection-des-mineurs-contre-la-pornographie-en-ligne) (2026-12-04), [référentiel PDF](https://www.arcom.fr/sites/default/files/2024-10/Arcom-Referentiel-technique-sur-la-verification-de-age-pour-la-protection-des-mineurs-contre-la-pornographie-en-ligne.pdf), [protection des mineurs](https://www.arcom.fr/nous-connaitre/notre-institution/pole-numerique-arcep-arcom/protection-des-mineurs-contre-la-pornographie-en-ligne). CNIL: [recommandation 7](https://www.cnil.fr/fr/recommandation-7-verifier-lage-de-lenfant-et-laccord-des-parents-dans-le-respect-de-sa-vie-privee). AGCOM: [96/25/CONS Allegato A](https://www.agcom.it/sites/default/files/media/allegato/2025/Allegato%20A%20-%20delibera%2096-25-CONS.pdf), [171/26/CONS](https://www.agcom.it/sites/default/files/provvedimenti/delibera/2026/171_26_CONS_clean%20e%20allegato%20A.pdf), [Agenda Digitale explainer](https://www.agendadigitale.eu/cittadinanza-digitale/identita-digitale/porno-accesso-con-verifica-delleta-tutti-i-dubbi-chiariti/). EU AV: [xident on double anonymity](https://xident.io/blog/double-anonymity-age-verification-unlinkability-compliance-theater-2026/) (vendor, 2026-11-16). Yoti: [Age Verification API](https://developers.yoti.com/age-verification-api) (`double_blind`). KIDS Act: sources in the table above.
