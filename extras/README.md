# Extras

An extra is code that a user adds to Codinger. Codinger does not run an extra until the user turns
it on in **Settings → Link previews**. A new install runs none of them.

Each kind of extra has its own folder, and Codinger knows what an extra does from the folder it is
in. A new kind is a decision in Codinger's core: it gets its own type, its own checks and its own
place in Settings. Today there is one kind:

- `link-cards`: code that makes the preview card for some kind of link (for example a link to a
  work item in a tracker). Links that no extra takes get the built-in card of a web page.

## Where extras are

- `extras/<kind>/` in Codinger's folder: examples that ship with Codinger.
  `extras/link-cards/ado-cards` is one.
- `~/.codinger/extras/<kind>/`: the user's own extras. A folder here with the same name as an
  example takes its place.

Each extra is one folder:

```
~/.codinger/extras/link-cards/my-tracker/
  extra.json   {"title": "My tracker cards", "description": "One or two sentences for Settings."}
  index.ts     export default { linkHandlers: [...] } satisfies Extra
```

## index.ts

The default export is an `Extra` (`shared/linkpreview.ts`):

```ts
import type { Extra } from '../../../shared/linkpreview.ts'   // a type import: Node removes it, so the path need not exist

export default {
  linkHandlers: [{
    id: 'issue',                              // unique in this extra
    title: 'Issues',                          // Settings shows it
    match: /^https:\/\/tracker\.example\/issue\/(\d+)/i,
    keep: '30 seconds; a day when closed',    // Settings shows it
    async resolve(m, url) {
      const issue = await getIssue(m[1])      // your own code: an API call, a CLI, a file
      if (!issue) return null                 // null: no card
      return {
        head: `Issue ${m[1]}`,
        title: issue.title,
        fields: [{ label: 'State', text: issue.state, tone: issue.closed ? 'ok' : undefined }],
        keep: issue.closed ? 86_400_000 : 30_000,   // ms: how long the card stays current
      }
    },
  }],
  prefetchHosts: ['tracker.example'],         // cards for these hosts load before the hover
  async status() { return haveToken() ? null : 'Needs a sign-in' },   // Settings shows it; null: ready
} satisfies Extra
```

- The server runs `index.ts` with Node's own TypeScript support: use only types that Node can
  remove (no `enum`, no `namespace`).
- Codinger loads an extra once in each run of the server. After a change to its code, restart
  Codinger.
- `keep`: give a live object (a running build, an open item) a short time, and a finished object a
  long time. When a card is older than its `keep`, the user sees the old card at once, with a
  turning refresh icon, and the new card replaces it.
- An extra runs in the server with the user's rights. Fetch only what the card needs, and never
  send the user's details to a host that the link does not name.

## The example: ado-cards

`extras/link-cards/ado-cards/` makes cards for Azure DevOps work items, pull requests and pipeline runs. It
uses the token of the user's Azure CLI sign-in (`az login`), and shows its state, reviewers,
checks and stages.
