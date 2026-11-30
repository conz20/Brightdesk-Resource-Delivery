# Contributing

- Keep this repository private engineering infrastructure.
- Use Node.js 24.22.3; do not downgrade pinned Brightdesk toolchains.
- Add a regression test before changing behavior.
- Keep runtime dependencies at zero unless separately reviewed and approved.
- Do not add product-specific UI or import product repository code.
- Do not introduce arbitrary URL fetching, redirects, telemetry, customer-content uploads, paid services or mandatory Brightdesk-Services dependencies.
- Never add a signing private key or a real production trust root to this repository or a customer application.
- Keep the manifest schema, runtime validation, tests and documentation aligned.
- Keep the signed-manifest verifier limited to caller-supplied public keys. Key generation, publication, rotation, revocation and recovery require a separately approved trust process.
- Do not claim production approval based on unit tests alone. Cross-platform filesystem and recovery qualification is required.
- Work on a feature branch and submit a pull request. Do not merge unverified changes.

Run:

```sh
npm run check
npm test
npm run verify
```
