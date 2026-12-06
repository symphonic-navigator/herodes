# Didit fixtures

Written from Didit's public API reference (docs/findings/yoti-didit.md, read 2026-12-06), **not recorded**: no sandbox application existed when milestone 10 was built. Replace them with recorded sandbox responses (manual workflow `sandbox-commercial.yml`) before the release; the provider mock reads its shapes from here.

- `workflow.json` is a **guess**: Didit documents no workflow object. The driver looks for the template name and the threshold under the field names in `src/workflow.ts`; the sandbox run settles the real shape.
- `decision-evidence.json` is the decision of an ordinary (non-ISO) workflow, with marker values: the driver must report `failed` and leak none of it.
