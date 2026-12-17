# Local Git history recovery

The iterations on `main` were reconstructed from local release packages and `docs/DEVELOPMENT-LOG.md`. This restores an auditable development narrative; it is not the original day-by-day Git history.

Evidence includes `release/dsh-plugin-engineering-weekly-0.1.0.tgz` through `0.4.0.tgz` and the recorded requirements, demos, and validation results. Version commits use the published package snapshots; later commits split the documented work. Unpublished intermediate states, exact file deltas, and original commit dates cannot be recovered, so reconstructed commits use the actual recovery time and mark `(reconstructed)` in their messages.

The original two commits are preserved on `backup/pre-reconstruction-2026-12-17`. The repository remains local-only with no remote configured.