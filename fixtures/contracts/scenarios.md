# SDK v2 contracts

Scenario: user loads just the data their application needs
- Given the HTTP server serves the repository's compiled v2 catalog
- When the user requests the model card, provider shard, index, model collection, and full catalog
- Then each call reaches only its own endpoint, returns usable data, and reuses it after a conditional 304

Scenario: user opens the same resource concurrently
- Given neither callers nor endpoints share a cached response
- When concurrent callers request the same resource from the same client
- Then only one request reaches that endpoint, cancellation detaches an individual caller, and timeout or refresh failure preserves the previous catalog

Scenario: user inspects provider-specific model details
- Given a canonical model and a provider with shared overrides, local overrides, and omitted properties
- When the user reads the resolved provider model
- Then the local fields take precedence, inherited fields are combined or omitted according to compiler rules, and protocol defaults match the compiled shard

Scenario: user resolves a known ID or alias
- Given exact IDs and case-sensitive aliases that can refer to multiple models across namespaces
- When the user resolves by exact ID, scoped alias, or unscoped name
- Then the SDK identifies the model, reports sorted ambiguous candidates, or reports that the identity was not found

Scenario: user loads a catalog published in the future
- Given a schema-2 catalog with new enum strings, protocol names, and optional nested fields
- When the user opens it offline
- Then they can read the new model and the unknown enum values
