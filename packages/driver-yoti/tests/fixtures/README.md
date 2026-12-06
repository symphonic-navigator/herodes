# Yoti fixtures

Written from Yoti's public API reference (docs/findings/yoti-didit.md, read 2026-12-06), **not recorded**: no sandbox account existed when milestone 10 was built. Replace them with recorded sandbox responses (manual workflow `sandbox-commercial.yml`) before the release; the provider mock reads its shapes from here.

`result.json` carries fields Yoti does not document for an `OVER` session (`date_of_birth`, `full_name`) with marker values, so the tests prove that anything extra is dropped.
