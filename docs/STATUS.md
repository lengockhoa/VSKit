# Project Status

## Freshness

- Last meaningful update: 2026-12-24
- Updated by: Claude Code
- Status confidence: high
- Stale after: 72h

## Snapshot

- Focus: VSKit `1.55.21` — Cmd/Ctrl+C in the results grid copies the selected cells/rows in the toolbar format; Cmd/Ctrl+N in the results tab adds a row (`VSKit.addResultRow`).
- Verification: `bash scripts/build.sh` green (4,809 passed / 4 skipped). VSIX `dist/vskit-1.55.21.vsix`, 2,288,877 bytes, SHA-256 `62664fa6591bb109e097c6add454a822b1d0e0fe26b92fdeda894603ed40ab28`.
- Distribution: GitHub release `v1.55.21` carries the VSIX; Marketplace publication remains paused.
- Open: `sql-updates` export/copy has no PK metadata and emits only skip comments.
- Timeout root cause is closed with receipts: repro-before reproduced the verbatim 120000ms failure against HEAD `ee9fe3a` (`/tmp/commitgen-repro/ROOT-CAUSE.md` — unanswered ACP `session/request_permission` left the turn with no settle path); the replacement print port settles bounded on every failure path (exit / spawn error / timeout / abort), pinned by tests.

## Technical notes

- The commit-gen guard rejects only empty or clearly-non-commit output (blobs, reasoning markers); Vietnamese-ness, length, and style no longer trigger a second model call — there is no retry pass at all (single call per click).
- Git diff context: `GIT_DIFF_MAX_BYTES = 4_096` (was 12 KB), `MAX_COMMIT_FILES = 40`, `MAX_COMMIT_PATH_CHARS = 100`; bytes are the budget unit (no token estimation). Host ceiling `COMMIT_GEN_TIMEOUT_MS` 120s still bounds the whole click; the print port itself caps at `--max-time 100`.
- No secrets, diff, or prompt content enters logs (metadata-only diagnostics, default-off). stderr content of the omp print child is never surfaced (tests pin this).

## Technical notes

- Grid UI regressions can arise from CSS auto-placement when banners are hidden; pin explicit grid rows and test the computed layout contract.
- Streaming growth should drive auto-follow from the render pass and compare scroll distance before the frame to avoid false unread state.
- Render untrusted model/tool content with `textContent`; do not convert it to live HTML.
