# Node.js runtime pin

This repository uses **Node.js 26.14.0 LTS**.

The Brightdesk portfolio baseline is Node.js 26.14.0 LTS. The official Node.js release was published on **30 November 2026** under the Lithium LTS line. It is the current Brightdesk-approved runtime baseline for this repository.

- Official release notes: https://nodejs.org/en/blog/release/v26.14.0
- Official release archive: https://nodejs.org/en/download/archive/v26.14.0
- Official download page: https://nodejs.org/en/download/

The package `engines`, strict verification command, regression test and GitHub Actions workflow all require the exact **26.14.0** patch. Do not silently fall back to Node 24, Node 22 or a different Node 26 patch.

Node 26 introduces runtime changes from the previous Node 24 pin. This repository must pass the complete suite on exact Node.js 26.14.0 before the upgrade is considered verified. If an approved GitHub-hosted runner is unavailable, keep the check marked pending; do not claim compatibility based only on source inspection.

This change applies to Resource Delivery. Other Brightdesk repositories must align with the portfolio baseline through their own feature branches and exact-head verification; this repository does not silently edit other repositories.
