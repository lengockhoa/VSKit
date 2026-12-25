# Project Status

## Freshness

- Last meaningful update: 2026-12-25
- Updated by: Claude Code
- Status confidence: high
- Stale after: 72h

## Snapshot

- Focus: VSKit `1.57.0` — SQL Updates export writes real `UPDATE` statements; SQL literals are escaped per database; values are read without losing digits or days; all vulnerable packages updated.
- Verification: `bash scripts/build.sh` green (4,965 passed / 4 skipped); 47 integration tests on live PostgreSQL, MySQL and SQL Server; `npm audit` 0. VSIX `dist/vskit-1.57.0.vsix`, 3,525,904 bytes, SHA-256 `7ab643dca6b8ece571a75bbb8ccb5f0b0e95fa7b856b73c3f0210e9f5153a5d3`. Checked in real VS Code on live SQL Server: SQL Updates copy (toolbar and one cell) and grid Save.
- Distribution: GitHub release `v1.57.0` carries the VSIX; Marketplace publication remains paused.
- Known limits: SQL Server `decimal`/`money` arrive as JavaScript numbers, so SQL Updates skips values over 15 digits; a JSON `null` reads as SQL `NULL`.
- Timeout root cause is closed with receipts: repro-before reproduced the verbatim 120000ms failure against HEAD `ee9fe3a` (`/tmp/commitgen-repro/ROOT-CAUSE.md` — unanswered ACP `session/request_permission` left the turn with no settle path); the replacement print port settles bounded on every failure path (exit / spawn error / timeout / abort), pinned by tests.

## Technical notes

- The commit-gen guard rejects only empty or clearly-non-commit output (blobs, reasoning markers); Vietnamese-ness, length, and style no longer trigger a second model call — there is no retry pass at all (single call per click).
- Git diff context: `GIT_DIFF_MAX_BYTES = 4_096` (was 12 KB), `MAX_COMMIT_FILES = 40`, `MAX_COMMIT_PATH_CHARS = 100`; bytes are the budget unit (no token estimation). Host ceiling `COMMIT_GEN_TIMEOUT_MS` 120s still bounds the whole click; the print port itself caps at `--max-time 100`.
- No secrets, diff, or prompt content enters logs (metadata-only diagnostics, default-off). stderr content of the omp print child is never surfaced (tests pin this).

## Technical notes

- Grid UI regressions can arise from CSS auto-placement when banners are hidden; pin explicit grid rows and test the computed layout contract.
- Streaming growth should drive auto-follow from the render pass and compare scroll distance before the frame to avoid false unread state.
- Render untrusted model/tool content with `textContent`; do not convert it to live HTML.
