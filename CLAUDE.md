# Codinger

## Commits

- When a change is done and the user gives a Go on the review (or says it works), commit this
  session's changes and push to `main`. Do not ask again.
- A push to `main` deploys https://web.codinger.app through `.github/workflows/deploy-web.yml`.
  Do not run `npx wrangler deploy` by hand.
- Many sessions share this checkout. Stage only your own changes, by path or by hunk. Do not use
  `git commit -a` or `git add -A`.
- When you commit only some hunks of a file, build the staged tree in a separate worktree before
  the push.
- Before a push, look at `list_sessions` for other sessions in this repo. If their commits go out
  with your push, name them in one line.
