# Changelog

## 0.2.0

- Catalog v2 makes developers, canonical models and provider offerings editable as TOML, with model specifications inherited by provider listings.
- The static API adds a provider index, self-contained provider shards, canonical model cards and shared LobeHub icons. The full API carries normalized model and provider records.
- The JavaScript, Python, Rust and Go SDKs support on-demand model and provider lookup, with client-side caching and support for new fields and catalog types.
- Catalog synchronization imports models.dev and LMSpeed specifications, preserves human-only edits and routes competing changes to review. Routine updates share a single PR.
- Data-only PRs validate the catalog and static artifacts. Code changes run the browser and cross-language SDK contracts.
