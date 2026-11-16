---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-14-retry-control-input

English | [中文](2026-11-14-retry-control-input.zh.md)

## Summary

Adds the retry message source for the empty user message that continues a Session after a failed turn; the ordinary user message keeps the browser prompt correlation and the optional Host-validated time zone.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-14-retry-control-input
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "56a7a828000469faf33d002b3d552b7fce0c0eddad70bd0c596e9e25387e1d1b"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "3200b6a29f7cfb11384ae9c11ace7a98d04bc17218771e4ce67e0b862cb19d3d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "f08944b0267c5864702ddacc7118db380a7fcfb0aeba6102e107674dabb36870"
    decision: same-version
  - root: "event:testy/model-request"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "a7ccb9e59f8999cff6391d06481404b9ce3d96886ac8f0d90fedc622e43f20a6"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-13-skill-catalog-incomplete"
    after: "d8c67d0407d8076fe72e510daacad6b9b91c062e85a7905b8e673210cc306c69"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The retry source is producer-owned attribution metadata on the existing empty user-message representation, declared as an attribution-only source kind. The agent loop, model-history derivation and prompt handling are unchanged. Older readers preserve the unknown source kind and treat the message as an ordinary user message, so they may show an empty context row; updated readers keep ordinary historical messages and hide only empty retry messages in Chat. Existing event discriminators and the Session format version are unchanged, and no new required event is introduced, so every affected root is a same-version change.

<a id="verification"></a>
## Verification

The session-controller suites exercise the continuation path with the retry source. The persistence catalog generator and the persistence change check ran after this record, and every affected root matches its recorded digest.

<a id="dev-note"></a>
## Dev Note

None.
