/**
 * Compatibility path for the durable model-selection projection.
 * The Agent core owns the definition (`@cortex/agent` `modelSelectionProjectionDefinition`);
 * this module keeps the former Session-controller import path for existing callers.
 * New code imports the definition from `@cortex/agent`.
 */

export { modelSelectionProjectionDefinition as modelSelectionProjection } from '@cortex/agent'
