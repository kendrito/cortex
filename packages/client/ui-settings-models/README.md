---
description: "Cortex Models settings: local OpenAI-compatible gateway configuration and read-only administrator routes."
kind: "package-reference"
---

# @cortex/client-ui-settings-models

## Summary

The Models page joins the provider directory, settings namespaces, and credential descriptions. Cortex limits end-user configuration to local OpenAI-compatible gateways such as LiteLLM. Administrator-provisioned external routes remain visible and usable, with Edit and Delete disabled. The plugin collects no product analytics and registers no external-provider onboarding dialog.

## Use this package

Add a model provider to configure an HTTP or HTTPS endpoint on `localhost`, `127.0.0.1`, or IPv6 loopback. The creation form offers `openai-completions` and `openai-responses`; catalog adoption and other wire protocols are unavailable. Enter at least one model or fetch the local endpoint's available models, select candidates, and save. Model discovery remains disabled for external endpoints, including an unsaved change to a previously local route.

The local route's editor supports its display name, endpoint, wire protocol, model list, and write-only API key. Clearing a required local endpoint or changing it to an external URL prevents both discovery and saving. Saving preserves the selected model; the composer owns model selection. API keys use the profile's credential reference, deriving `<ROUTE>_API_KEY` when necessary. Blank keys preserve existing or native authentication.

A key already saved in the credential store shows as a fixed-length mask that carries none of the key's characters or its length; the key itself never reaches the browser. The mask cannot be copied, cut, or revealed, and typing replaces the whole key. Backspace or Delete on the mask, or emptying a replacement, stages removal of the saved key: Apply removes it through `credentials.unset` before the settings write, and Cancel keeps it. A pending removal blocks model discovery until it is saved. If the removal succeeds but the settings write fails, the card says the key is gone, offers Apply to retry the settings only, and Close leaves the partial result in place.

**Fetch models** opens the picker with the configured models checked. Confirming adds the newly checked candidates and removes the unchecked configured ones in the draft; configured rows the provider does not list stay, and a confirmation that would empty the list is refused. Drag a model's reorder handle to change its position, or focus the handle and use the up and down arrow keys. Apply saves the order and Cancel discards it; each model keeps its settings, expanded options, and unfinished capacity text when moved. The row drag preview and reduced-motion-aware row animations come from `@cortex/client-ui-primitives`.

**Customized settings** also edits the route's `retryPolicy`, built from the schema the adapter publishes. **Retry policy** defaults to the inherited policy; choosing **Transient errors** or **All errors** writes a user-layer policy. Transient mode edits the maximum retry count and the retried error codes, ticked from the choices the schema publishes and shown in words, plus any inherited or stored code outside them, shown verbatim; a third-party code is added under **Custom error code**. Both modes edit the initial delay, maximum delay, and jitter ratio under **Backoff**. Empty fields keep the inherited value, and Apply stays disabled while a field holds a value the adapter refuses, such as a fractional retry count, a delay that is not positive, or an initial delay above the maximum. Choosing the default again removes the user-layer policy.

Configured external providers and providers without an explicit local endpoint are administrator-managed rows. Local routes using a non-OpenAI wire protocol are also locked. The policy is a client-side UX restriction, not a server authorization boundary: backend settings APIs and administrator configuration retain their full provider capabilities.

Deleting an editable route requires confirmation. The page removes a credential only when it owns the exact derived reference and the credential is writable. Other credentials remain unchanged.

The versioned welcome notice remains available in the browser. Its acknowledgement is persistent for a local settings scope and process-local for a remote browser scope.

## Understand the implementation

`ModelsSettingsStore` owns one observable snapshot and joins Remote results with the shared settings mirror. Namespace revisions fence writes so a stale editor cannot overwrite a newer settings change. Provider cards receive injected operation callbacks and synchronous schema operations, never a client context. Successful writes refresh the shared snapshot; pushed settings, credential, and adapter updates refresh only after the page has first loaded.

`lockdown.ts` owns the allowed endpoint and protocol predicates. `ModelsSection` disables locked rows and omits catalog adoption. The creation and edit cards apply the same restrictions before saving or endpoint interrogation. Model candidates are copied into a draft and written only after an explicit save; existing fields that the editor does not expose survive edits.

The section declares `settings.models.provider-card` for keyed provider contributions and `settings.models.footer` for ordered additions. Slot registration and dictionaries follow the owning plugin's disposal lifecycle. Product analytics callbacks are absent.

## Further Exploration

- [LLM adapters](../../llm/README.md) own model routing and administrator-provisioned capabilities.
- [Client settings](../ui-settings/README.md) owns configuration forms and immutable schema operations.
- [Credentials](../../credentials/credentials/README.md) owns write-only secret storage.

## Dev Note

**Runtime invariant:** No companion is published. The plugin renders joined Host state and routes mutations through existing configuration and credential owners.

## Model Experience

None, as this browser plugin registers no model-facing tools or prompt sections.

#### KV Cache effect

None. Settings display and draft editing do not construct model requests.

## Known Limitations and Deferred Work

- The local-only policy is enforced by the UI; administrator APIs remain available by design.
- The curated editor does not expose every adapter option, such as timeouts. Administrators configure remaining options in the profile document.
- The loopback URL identifies the machine running the provider request. Remote browser deployments must provision their routes administratively.
