# Example: Project Magnum (Ledger)

A **documentation-only case study** showing how a real project, **Magnum** (a ledger application built on Python + FastAPI + React), structured its AIDLC artifacts under the `full` profile. The kit's core docs deliberately do not encode any of these specifics.

> **Status:** historical case study — NOT runnable. The HLD/LLD/REQ files referenced below live in the external Magnum project and are not shipped with the kit. For a runnable, copy-pasteable end-to-end journey you can execute today, see [`examples/walkthrough/README.md`](../walkthrough/README.md); its steps are exercised by CI (`tests/test_walkthrough.py`).

---

## Component decomposition (CSCI-style)

Magnum is decomposed into 13 CSCIs (Computer Software Configuration Items). Each CSCI owns its own REQ document, HLD, and one or more LLDs.

| CSCI | Domain | HLD path | LLD path(s) |
|------|--------|----------|-------------|
| CSCI-01 | DOMAIN — pure-Python domain models | `docs/design/hld/DES-DOMAIN-HLD.md` | `docs/design/lld/DES-DOMAIN-LLD-MODELS.md` |
| CSCI-02 | SERVICE — async services + CRUD | `docs/design/hld/DES-SERVICE-HLD.md` | `docs/design/lld/DES-SERVICE-LLD-*.md` |
| CSCI-03 | TRANSPORT — FastAPI router layer | `docs/design/hld/DES-TRANSPORT-HLD.md` | `docs/design/lld/DES-TRANSPORT-LLD-*.md` |
| CSCI-04 | DATA — SQLAlchemy ORM, migrations | `docs/design/hld/DES-DATA-HLD.md` | `docs/design/lld/DES-DATA-LLD-*.md` |
| CSCI-05 | API — `/api/v1/*` external surface | `docs/design/hld/DES-API-HLD.md` | `docs/design/lld/DES-API-LLD-*.md` |
| CSCI-06 | AUTH — session + RBAC | `docs/design/hld/DES-AUTH-HLD.md` | (inline in HLD) |
| CSCI-07 | CONFIG — env, secrets, feature flags | `docs/design/hld/DES-CONFIG-HLD.md` | (inline in HLD) |
| CSCI-08 | LOGGING — structured logs | `docs/design/hld/DES-LOGGING-HLD.md` | (inline in HLD) |
| CSCI-09 | API-CLIENT — frontend HTTP client | `docs/design/hld/DES-API-CLIENT-HLD.md` | (inline in HLD) |
| CSCI-10 | TYPES — shared TS types | `docs/design/hld/DES-TYPES-HLD.md` | (inline in HLD) |
| CSCI-11 | COMPONENTS — React components | `docs/design/hld/DES-COMPONENTS-HLD.md` | `docs/design/lld/DES-FRONTEND-LLD.md` |
| CSCI-12 | PAGES — route-level views | `docs/design/hld/DES-PAGES-HLD.md` | `docs/design/lld/DES-FRONTEND-LLD.md` |
| CSCI-13 | STATE — TanStack Query, contexts | `docs/design/hld/DES-STATE-HLD.md` | `docs/design/lld/DES-FRONTEND-LLD.md` |

REQ-IDs follow the `REQ-CSCI-NN-NNN` pattern (e.g. `REQ-CSCI-11-100`), reserved in 10-count buckets per CSCI.

---

## Identifier formats (full profile)

```
REQ pattern:    REQ-CSCI-\d{2}-\d{3}     (e.g. REQ-CSCI-11-100)
TEST pattern:   TEST-(UNIT|INT|E2E)-(BE|FE)-\d{4}
                                          (e.g. TEST-UNIT-FE-0042)
Branch prefix:  f/<slug>, b/<slug>, h/<slug>, r/<slug>, d/<slug>
Commit prefix:  Task NN: <subject>
```

The `BE`/`FE` dialect on test IDs is unique to Magnum's split repo (Python backend + React frontend in one tree); pure-backend or pure-frontend projects drop the dialect.

---

## Logger naming convention

Magnum uses `logging.getLogger("magnum.xxx")` for every logger, with a stable second-segment naming convention (`magnum.api`, `magnum.auth`, `magnum.db`, etc.). Standard BE-7.2 in the kit's standards encodes the **shape** (project-specific dotted prefix); the literal string `magnum` is host-project knowledge.

---

## Long-lived integration branch

During Magnum's performance-enhancement initiative the team ran a long-lived integration branch named `f/performance-enhancements` — protected by CI but allowing direct push (no PR ceremony) for the team of 1-2 working on it. The kit's standards describe the *pattern* (long-lived integration branches), not Magnum's specific branch name.

---

## How to use this example

When you adopt the kit and you're trying to figure out:

- **"How granular should my components be?"** — Magnum's 13 CSCIs is on the heavy end. Most projects will start with 3-6.
- **"What does a populated `[[components.list]]` look like?"** — see the table above; each row maps one-to-one to a `[[components.list]]` entry.
- **"How do I structure design docs for a fullstack repo?"** — Magnum's HLD-per-CSCI + shared LLD-FRONTEND for the React side is one workable shape.

If a project-specific reference (e.g. "the magnum logger naming convention") shows up in the kit's core docs, **that's a bug** — file a task to move it here.
