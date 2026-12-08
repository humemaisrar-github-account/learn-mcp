# Changelog

All notable changes to this server. The version lives in `package.json`.

## 1.0.0 — 8 December 2026

First production release, prepared in step 18.

### Added

- Production and staging Workers from one codebase, each with its own Neon branches, D1 database, KV namespace, Hyperdrive configs, queues, dead-letter queues, Workflow and secrets.
- `npm run deploy`, `npm run deploy:staging` and `npm run deploy:production` scripts.
- CI that runs the unit tests, the architecture check and the eleven integration suites, then deploys staging on `main` and production after a manual approval, with an eval gate against staging when an Anthropic API key is configured.
- `TEST-PLAN.md`: a cross-client checklist covering all 31 tools and four widgets in claude.ai, Claude Desktop and ChatGPT.
- `RELEASE.md`: environments, versioning, gradual rollout, rollback, secrets and the post-release watch.
- `CHANGELOG.md`.

### Changed

- The development environment now runs locally against the `step-18` Neon branches; integration tests and evals target those branches instead of step 17's.
