---
kind: upgrade-guide
description: "Image read requests carry the complete attachment reference; Cortex still requires the image to belong to the Session."
---

# Image read requests carry the complete attachment reference

## Change

`session/attachment` accepted `{ sessionId, attachmentId }`. It now requires `{ sessionId, attachment: ref }`, where `ref` is an `ImageAttachmentRef` with `attachmentId`, `mediaType`, `bytes`, `width`, and `height`. The Client's `session.readAttachment()` takes the complete reference instead of an id.

The Host passes the reference to `AttachmentStore.readImage(ref)`, which verifies the id, actual format, byte length, width, and height against the stored object. The response remains `{ attachment, data }`, with base64 bytes in `data`. It preserves the supplied reference, including optional `name` and `originalDimensions`; those two display fields are not verified against the file. Missing, corrupt, and mismatched objects fail explicitly.

Cortex keeps the Session-membership check that upstream removed: the addressed Session log must reference the image. A reference absent from that Session fails with `session/attachment-invalid` and reason `ATTACHMENT_NOT_REFERENCED`, and an absent Session still fails with `session/not-found`. Connection authentication and Gateway permission checks still apply.

## Migration

1. Update wire calls from `{ sessionId, attachmentId: ref.attachmentId }` to `{ sessionId, attachment: ref }`, using the complete reference from the message image block. Update Client calls from `session.readAttachment(ref.attachmentId)` to `session.readAttachment(ref)`.
2. Treat returned `name` and `originalDimensions` as the caller's display information.
3. Confirm that a request with a complete reference reads an image of the supplied Session, and that a reference from another Session, a missing image, and mismatched metadata all fail. Session logs and stored images need no migration.
