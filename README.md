# Herodes

Herod ordered the children killed; this service only turns them away. The name is deliberate: under EU rules on protecting minors online, a small provider cannot carry the duties that come with under-18 users, so its products are for adults only, harmless or not. Herodes is the one place that carries that decision, so no product has to think about age again.

Herodes is a small self-hosted service that answers one question for any number of apps: **is the person behind this identifier a verified adult?** Apps hand the person to Herodes, Herodes lets them prove their age through a pluggable proof source (EU age verification app, EUDI wallets, Yoti, Didit), keeps only the result, and gives the app a signed `confirmed` or `not_confirmed`. Nothing more.

Status: specification and implementation plan, no code yet.

| Document | What it is |
|---|---|
| [PROJECT-BRIEF.md](PROJECT-BRIEF.md) | Intent and Chris's decisions, with reasons |
| [docs/spec.md](docs/spec.md) | The service specification (draft for approval) |
| [docs/plan.md](docs/plan.md) | Implementation plan in milestones (draft for approval) |
| [spec/dac-v1.md](spec/dac-v1.md) | Delegated Age Check v1, the app contract (MIT) |
| [docs/copy.md](docs/copy.md) | Text of the blocking and hosted pages |
| [docs/reviews/2026-12-06-blue-team.md](docs/reviews/2026-12-06-blue-team.md) | Blue-team review of the brief |

## Licenses

| Part | License |
|---|---|
| `spec/` (the DAC contract), reference client, conformance suite, example app | MIT |
| Everything else (the service and its drivers) | AGPL-3.0-or-later |
