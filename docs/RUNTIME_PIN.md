# Node.js runtime pin

This repository uses **Node.js 24.22.3**.

The earlier 24.22.2 pin was superseded by the official 24.22.3 LTS security release on 11 November 2026. The Node.js project lists multiple High-severity HTTP/2 and TLS fixes in that release. Keeping this repository on 24.22.2 would knowingly retain those runtime vulnerabilities.

- Official release: https://nodejs.org/en/blog/release/v24.22.3
- Official security announcement: https://nodejs.org/en/blog/vulnerability/november-2026-security-releases

The package engine, strict verification command, and GitHub Actions workflow all require the exact 24.22.3 patch. Do not silently fall back to Node 22 or an older Node 24 patch.

This change applies to Resource Delivery. Other Brightdesk repositories that still pin 24.22.2 need a coordinated portfolio-level runtime update and their own exact-head verification; this repository does not silently edit other repositories.
