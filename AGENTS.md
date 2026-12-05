# Working on LMSpeed Models

Read [CONTRIBUTING.md](CONTRIBUTING.md) for catalog conventions, attribution and verification commands.

- Edit developer records in `developers/<id>.toml`, canonical model specs in `models/<developer>/<model>.toml`, provider metadata in `providers/<provider>/provider.toml`, and provider listings in `providers/<provider>/models/<safe-slug>.toml`.
- Use `schema = 2` and Windows-safe lowercase ASCII paths. Keep reserved device names and trailing dots out of filenames. Store the exact provider API identifier in `provider_model_id` when it differs from the listing path.
- Use RFC 3986 ASCII URLs with percent encoding for Unicode. Use available LobeHub slugs in `icon`. Use positive limits and omit unknown values. Keep ingestion timestamps out of the catalog and preserve relevant leading comments and official source links.
- Keep provider prices and protocol overrides in listings. Point `model` and aliases at existing canonical IDs.
- For a human catalog edit, keep the imported upstream baseline in `.sync/upstream-state.json` intact so the next sync can detect the edit. Generated artifacts belong to the build.
- Verify data changes with `pnpm validate`, `pnpm build` and `pnpm exec tsx scripts/validate-artifacts.ts`. For code changes also run `pnpm check` and exercise the affected SDK or site entry points.
