# Changelog

Highlights of every release. The full notes are on the [GitHub releases](https://github.com/voyage-ai/typescript-sdk/releases) page.
This file is updated automatically from the release notes.

## [0.6.1](https://github.com/voyage-ai/typescript-sdk/releases/tag/0.6.1) - 2026-12-06

- Typed API errors: 400 responses now throw `VoyageAI.ClientRequestError`, 500 responses throw `VoyageAI.ServerError`. Both extend `VoyageAIError`, so existing `instanceof VoyageAIError` handling keeps working.
- MongoDB Atlas API keys (`al-` prefix) are routed to `ai.mongodb.com` by default ([#57](https://github.com/voyage-ai/typescript-sdk/pull/57)).
- Client metadata headers simplified to `User-Agent`, `X-Voyage-Wrapper` and `X-Voyage-Model` ([#70](https://github.com/voyage-ai/typescript-sdk/pull/70)).
- `VoyageAI`, logging, environment and serialization are exported from the package root ([#46](https://github.com/voyage-ai/typescript-sdk/pull/46)).
- `@huggingface/transformers` v4 is supported as a peer dependency (v3.8+ still works).

[Full release notes](https://github.com/voyage-ai/typescript-sdk/releases/tag/0.6.1)
