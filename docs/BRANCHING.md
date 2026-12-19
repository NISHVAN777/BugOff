# Branching workflow

| Branch | Purpose |
|---|---|
| `main` | Released, stable code. Changes arrive only through a PR from `develop` (or a `hotfix/*`). |
| `develop` | Integration branch. Every feature merges here first. |
| `feature/<name>` | One feature per branch, cut from `develop`, merged back with `--no-ff` or a PR. |
| `fix/<name>` | Non-urgent bug fixes, cut from `develop`. |
| `hotfix/<name>` | Urgent production fixes, cut from `main`, merged into both `main` and `develop`. |

## Day to day

```bash
git checkout develop && git pull
git checkout -b feature/my-feature
# ...work, commit with conventional messages (feat:, fix:, chore:, docs:, test:)
git push -u origin feature/my-feature
gh pr create --base develop
```

Release: open a PR `develop -> main`, then tag it (`v0.1.0`).
