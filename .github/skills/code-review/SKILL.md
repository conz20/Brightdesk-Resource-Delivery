---
name: code-review
description: Use when reviewing a Brightdesk pull request or assessing proposed changes for correctness, security, privacy, compatibility, or release risk.
---

# Brightdesk pull-request review

Review the exact pull-request head, not an earlier commit or a similar branch. Read the PR description, changed-file list, full diff, and relevant surrounding code, tests, repository instructions, and dependent contracts.

## Review priorities

1. **Requirements and scope:** Does the change satisfy the stated task without changing the fixed ten-product catalogue, product identity, or approved architecture?
2. **Correctness:** Check user-visible behaviour, data handling, error paths, compatibility, persistence, and edge cases. Look for regressions in callers and shared components.
3. **Security and privacy:** Check trust boundaries, permissions, secret handling, external network access, customer-data handling, unsafe file access, and unexpected write or release operations.
4. **Dependencies and assets:** Check source, licence, notices, provenance, version pins, redistribution rights, and whether a new runtime or network dependency is allowed.
5. **Tests and evidence:** Confirm that tests cover meaningful behaviour and that CI evidence belongs to the exact head SHA. Identify skipped, missing, stale, or incomplete checks.
6. **Documentation:** Ensure user-facing claims, README status, security notes, release statements, and generated records match the implementation and current evidence.

## Findings

- Report concrete defects first, with file paths, line references, impact, and a clear explanation.
- Separate confirmed defects from questions, risks, and improvements. Do not present speculation as a finding.
- Check whether an apparent defect is already fixed in a later commit before reporting it.
- Do not demand tests for constants or trivial wiring when the behaviour is already clear; do require regression coverage for a meaningful bug or safety boundary.
- Never recommend deleting, disabling, skipping, or weakening a test merely to make CI green.
- If no blocking finding is supported, say that no blocking issue was found in the reviewed scope. Do not claim the PR is fully safe or that unrun checks passed.

A review is not permission to merge. Do not approve, merge, close, relabel, or retarget a PR unless the owner explicitly requests that exact action.
