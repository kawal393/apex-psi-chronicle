# apex-psi-chronicle

APEX PSI public notary. Watches public terms / privacy / disclosure pages
(`targets.json`), hashes their readable text, diffs against the last
snapshot, and seals every first sighting and every change into the APEX PSI
ledger. Facts only — what the page said, when, and what changed. No
judgments.

Run locally:

```sh
node chronicle.mjs --out out
```

State lives in `out/`: `state.json`, `snapshots/`, `chronicle-log.jsonl`.
The GitHub Actions workflow in `.github/workflows/chronicle.yml` runs it on
a schedule and commits the updated state back to this repository.
