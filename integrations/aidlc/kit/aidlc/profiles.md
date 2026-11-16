# AIDLC Profiles

Three calibrated configurations of the AIDLC, picked via `profile:` in [`aidlc.config.toml`](aidlc.config.toml). Each profile sets every gate, artifact, and ID format to a coherent default. Pick one based on where the host project sits on the maturity curve.

> A fourth profile, `maintainer`, exists but is not offered to host projects — it encodes the AIDLC kit's own development policy. `aidlc init` will not install it and `aidlc migrate` will not select it. See `docs/development/maintainer-profile.md` (kit repository) in the kit repository.

| Concern | `minimal` | `standard` | `full` |
|---------|-----------|------------|--------|
| **Best for** | New repos, retrofits with no rigor | Repos shipping real features wanting traceability | Mature, compliance-sensitive, multi-agent codebases |
| **Time to install** | ~10 minutes | ~1 hour | ~1 day |
| **Day-1 CI failure risk** | None | Low (waivers cover gaps) | Medium (full RTM expected) |

## Gate matrix

> `off` — gate skipped entirely. `soft` — runs, warns only. `hard` — runs, fails CI on violations.

| Gate | Phase | `minimal` | `standard` | `full` |
|------|-------|-----------|------------|--------|
| G-REQ | Intake (REQ-ID exists) | off | hard | hard |
| G-DES | Design (refs resolve) | off | soft | hard |
| G-PLN | Planning (task schema) | soft | hard | hard |
| G-IMP | Implementation (commit prefix, test tags) | soft | hard | hard |
| G-VAL | Validation (RTM clean) | off | soft | hard |
| G-MRG | Integration (CI green) | off | hard | hard |
| G-DEP | Deployment (runbook) | off | soft | hard |
| G-AUD | Audit (task → done) | soft | hard | hard |

## Artifact matrix

> `optional` — template available, never required. `required` — gate fails when missing for in-scope work. `off` — template hidden.

| Artifact | `minimal` | `standard` | `full` |
|----------|-----------|------------|--------|
| HLD | optional | required | required |
| LLD | optional | required | required |
| ADR | optional | required | required |
| Runbook | optional | optional | required |
| Agent manifest | off | optional | required |
| Hotfix template | off | optional | required |
| RTM | off | required | required |

## Identifier formats

The full set of standards rules applied to REQ-IDs lives in [`standards.md` §1](standards.md#1-requirements-quality-standard-req-). The CSCI-specific 10-count bucket rule (REQ-1.3) only applies on `full` (or any profile whose `identifiers.req_id_format` resolves to the CSCI shape).

| Identifier | `minimal` | `standard` | `full` |
|------------|-----------|------------|--------|
| Requirements | `REQ-\d{3}` | `REQ-\d{3}` | `REQ-CSCI-\d{2}-\d{3}` |
| | (`REQ-001`) | (`REQ-001`) | (`REQ-CSCI-11-100`) |
| Tests | `TEST-\d{4}` | `TEST-(UNIT\|INT\|E2E)-\d{4}` | `TEST-(UNIT\|INT\|E2E)-(BE\|FE)-\d{4}` |
| Tasks | `task-\d+-[a-z0-9-]+` | (same) | (same) |
| Commit prefix | `Task \d+:` | (same) | (same) |

## Component decomposition

| | `minimal` | `standard` | `full` |
|---|-----------|------------|--------|
| Numbering | simple (flat) | simple (flat) | CSCI (hierarchical) |
| Component count | not tracked | not tracked | enumerated in config |

## Which templates each profile uses

Every template ships with every profile; the table says which ones the
profile's gates expect you to use.

| File | `minimal` | `standard` | `full` |
|------|-----------|------------|--------|
| `requirement.md` | hidden | shown | shown (CSCI-flavored) |
| `hld.md` | shown | shown | shown |
| `lld.md` | shown | shown | shown |
| `adr.md` | shown | shown | shown |
| `runbook.md` | shown | shown | shown |
| `agent-manifest.yml` | hidden | shown | shown |
| `hotfix.md` | hidden | shown | shown |
| `waivers.md` | shown (Design Waiver only) | shown (all 3 blocks) | shown (all 3 blocks) |
| `rtm-waivers.md` | hidden | shown | shown |
| `review.md` (review loop) | off | advisory (soft) | required on reviewable gates; design gate needs a human record for Architectural scope |

## Upgrade path

The kit assumes projects move forward through profiles. The recommended cadence:

1. **Start on `minimal`** at project birth. Adopting the kit costs ~10 minutes and unlocks the prompt log + task tracker + lifecycle vocabulary immediately.
2. **Move to `standard`** once the codebase has shipped 2-3 real features. By then the team has organic intuitions about what to track; the profile change cascades the right gates without rewiring anything.
3. **Move to `full`** only when one of these is true: regulatory compliance is in scope, the codebase has > 10 distinct components, or you've started running multi-agent swarms in earnest. Most projects never need this profile.

To upgrade: run `aidlc migrate --to <profile>`. It resets every profile-derived setting to the new profile's default (hand-edited settings stay), re-resolves the config, and warns when the REQ-ID format changed. Renumbering existing REQs and test tags is deliberately left to you: which requirement becomes which is project knowledge. Then run `aidlc check` and add `RTM-waivers.md` rows for any gaps you accept.

## Downgrade path

Downgrades are also legal. If `full` turns out to be ceremony theatre for your team, drop to `standard` with `aidlc migrate --to standard`. Nothing is deleted: artifacts the lighter profile no longer requires stay where they are.

## When neither profile fits

Fork the matrix. Edit `gates:`, `artifacts:`, and `identifiers:` directly under the `overrides:` section of `aidlc.config.toml`, with a reason for each deviation. If you accumulate > 3 overrides you've effectively defined a fourth profile — at that point either:

- Submit a PR upstream proposing the fourth profile, or
- Pin your forked config in your project and document it in `CLAUDE.md`.

Both are acceptable; the matrix is a starting calibration, not a religion.
