---
name: brightdesk-portfolio-boundaries
description: Use when a task could change Brightdesk product scope, repository roles, customer privacy, data flows, online services, integrations, or cross-repository dependencies.
---

# Brightdesk product and trust boundaries

## Product catalogue

The customer catalogue is fixed at exactly ten products:

- Pages
- Sheets
- Decks
- Notes
- Database
- Forms
- Lists
- Planner
- To Do
- Workspace

The Suite combines the ten products and is not an eleventh product. Do not introduce Outlook, OneDrive, Teams, or any other unapproved customer product.

Repository roles are distinct: Brightdesk-AI is private internal engineering tooling; Brightdesk-Wiki is a separate Help website; Brightdesk-Resource-Delivery is shared infrastructure; Brightdesk-Services is experimental and optional; Brightdesk-Type-Preview is local and offline; Brightdesk-Printing and Brightdesk-Voice are supporting repositories; Brightdesk-Assets and Brightdesk-Fonts are supporting asset libraries; Brightdesk-Archives is recovery infrastructure. Do not reclassify these as customer products or mandatory runtime services.

## Customer commitments

Brightdesk is free forever. Do not add subscriptions, trials, paid tiers, billing, customer accounts, sign-in, passwords, profiles, licence activation, or licence servers.

Do not add ads, telemetry, analytics, crash reporting, customer document or text uploads, remote processing of customer content, cloud storage, cloud sync, or hosted collaboration. Customer applications may connect only for official Brightdesk updates and Brightdesk-controlled language-resource discovery, download, and update. Do not introduce third-party runtime dictionary downloads or remote AI services.

## Decision checks

Before adding a service, integration, dependency, or network request, answer:

- Does it operate only on the user's device or on approved Brightdesk-controlled infrastructure?
- Does it transmit any customer text, document, metadata, or usage information?
- Does it add an account, credential, subscription, external dependency, or ongoing cost?
- Does it make Brightdesk-Services, Brightdesk-AI, a hosted preview, or another optional service mandatory?
- Does it change the approved product catalogue or public product claims?

If any answer conflicts with the commitments above, do not implement it. Explain the conflict and propose an offline or user-controlled alternative.
