---
kind: upgrade-guide
description: "The pi-ai dependency moves from 1.0.2 to 1.3.0, changing catalog routes, model IDs, protocols, reasoning replay, and invalid tool-argument handling."
---

# pi-ai 1.3.0

## Change

`@cortex/llm-pi-ai` pins `@earendil-works/pi-ai` 1.3.0 (previously 1.0.2) with its reviewed Cortex patch. The generic adapter still starts with an empty provider map, so only administrator-configured routes are affected. Explicit profile overrides still win.

| Area | New behavior |
|---|---|
| Azure | The catalog route `azure-openai-responses` is renamed `azure`, one route carrying both the Responses and Completions protocols. A model absent from that mixed catalog needs an explicit route-level `api`. Deployment names go in `AZURE_OPENAI_DEPLOYMENT_NAME_MAP` with the catalog model id kept. |
| Catalog | Some model IDs leave the catalog and some context or output limits decrease. Stored `modelOverrides` for a removed ID report a missing-catalog diagnostic; explicit `models` entries lose their catalog defaults. |
| `kimi-coding` | Uses `openai-completions` at `https://api.kimi.com/coding/v1` instead of `anthropic-messages` at `/coding`. |
| `opencode`, `opencode-go` | Endpoints replace `/zen` with `/inference`. |
| Reasoning choices | Xiaomi MiMo catalogs offer only `off` and `high`; `kimi-coding/kimi-for-coding-highspeed` does not offer `off`. |
| Reasoning history | Outgoing requests omit thinking that came from another provider, API, or model instead of converting it to text. |
| Invalid completed tool arguments | The attempt fails with `MALFORMED_RESPONSE` before tool dispatch and publishes no successful replay state. The default normal retry policy excludes this code. |

Stored history is kept; returning to the original model restores its native replay metadata. Output truncated by the token limit still drops incomplete tool calls. Credentials need no migration.

## Migration

1. Rename a configured `azure-openai-responses` provider key to `azure`, and add a route-level `api` for models the catalog does not list.
2. In Settings → Models, check every configured route for missing-catalog diagnostics and replace removed model IDs; IDs have no automatic replacement. Review capacity and reasoning overrides against the endpoint's supported values.
3. Review `providers.<provider>.baseURL`, `api`, and `compat` overrides. For overrides that follow the upstream Kimi Coding endpoint, use the Completions protocol and `/v1` path; update OpenCode URLs to `/inference`. Custom gateways keep their own protocol and path.
4. Replace unsupported reasoning selections in profiles, presets, and Sessions with a level the current model metadata shows.
5. Put facts that must survive a model change in user messages or normal replies, not in private reasoning.
6. For `MALFORMED_RESPONSE`, inspect the reported arguments and correct the model or gateway output. Verify each route with a short prompt and one tool call. See the [adapter reference](../../../../packages/llm/llm-pi-ai/README.md).
