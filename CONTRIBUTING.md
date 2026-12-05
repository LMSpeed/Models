# Contributing

Install the locked dependencies with Node.js 22+ and `pnpm install --frozen-lockfile`.

## Edit catalog TOML

- Add developer metadata in `developers/<id>.toml`.
- Add provider-independent specifications in `models/<developer>/<model>.toml`. The developer must exist.
- Add provider metadata in `providers/<provider>/provider.toml`.
- Add a listing in `providers/<provider>/models/<safe-slug>.toml`. Use `model = "<developer>/<model>"` to inherit canonical specifications. Put provider-specific APIs, overrides and prices in the listing. When the provider expects an ID different from the filename, put the original value in `provider_model_id`.
- Add external or historical IDs to `aliases.toml` with an existing canonical model as the target.

Use `schema = 2` in catalog records. Use lowercase ASCII letters, digits, dots, underscores and hyphens in path segments. Start each segment with a letter or digit, avoid trailing dots and Windows device names such as `con`, `nul`, `com1` and `lpt1`. The catalog also supports nested safe listing paths for provider IDs that contain slashes. Preserve punctuation such as colons in `provider_model_id`.

Use strict RFC 3986 ASCII URIs in URL fields and percent-encode Unicode path components. Use the base slug from the pinned `@lobehub/icons-static-svg` dependency in `icon`. For brands without a LobeHub mark, use a sanitized models.dev asset in `logos/upstream/`. Supply positive integers for limits and omit unknown or inapplicable limits. Record official references with `[[sources]]` entries or header comments. A meaningful `checked_at` date is allowed for sources. Avoid ingestion timestamps and commit hashes in TOML.

Before opening a data PR, run the same checks as the fast CI job.

```sh
pnpm validate
pnpm build
pnpm exec tsx scripts/validate-artifacts.ts
```

## Change tooling or SDKs

Run `pnpm check`, the catalog checks above, and the SDK contract and Playwright checks for the affected code. If you change a public SDK or schema behavior, add a `.changes/<name>.json` record with a `type` of `patch`, `minor` or `major` and a short user-facing `summary`. Keep third-party attribution in [NOTICE.md](NOTICE.md).

## Review synchronization

The sync workflow combines models.dev provider data with LMSpeed model specifications. It compares the last imported upstream baseline, the checked-in TOML and the new upstream values. Synchronization updates upstream SVGs using their stored content hashes and preserves locally edited files. Routine updates share the `automation/sync-catalog` branch. An outlier or a competing edit gets a `needs-review` PR with its reasons and, for conflicts, the base, current and incoming values. Review the proposed value against the source and edit the PR if the catalog should keep the human correction.

Run `pnpm sync --out <empty-directory>` from a checkout with committed catalog edits to generate the same patches locally. The GitHub App publisher uses the `automation` environment, whose App needs repository Contents and Pull requests read/write permissions. Enable auto-merge in the repository and require the `required` check.
