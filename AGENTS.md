# Codinger

## Commits

- When a change is done and the user gives a Go on the review (or says it works), commit this
  session's changes and push to `main`. Do not ask again.
- A push to `main` deploys https://web.codinger.app through `.github/workflows/deploy-web.yml`.
  Do not run `npx wrangler deploy` by hand.
- Work in a worktree of your own: `git worktree add .claude/worktrees/<name> -b <name> origin/main`,
  after a fresh `git fetch`. To push, rebase on `origin/main` and push to `main`. Then
  fast-forward the main checkout (`git merge --ff-only`), restart Codinger, and remove the worktree.
- The running Codinger serves the main checkout. To try a change before the push, run a second
  server from the worktree: `PORT=4560 CODINGER_HOME=$(mktemp -d) npm start`. It has no sessions.
  Do not use port 4546: the running Codinger serves artifacts there (`PORT + 1`).
- Older sessions still work in the main checkout. There, stage only your own changes, by path or
  by hunk. Do not use `git commit -a` or `git add -A`. When you commit only some hunks of a file,
  build the staged tree in a separate worktree before the push.
- Before a push, look at `list_sessions` for other sessions in this repo. If their commits go out
  with your push, name them in one line.
