# Codinger

**[codinger.app](https://codinger.app)**

A web UI over Claude Code where you reply the way you'd mark up a draft: select any
passage of Claude's answer and comment on it in the margin, answer its questions
where it asks them, and send everything you've queued in one go. Approve or reject the
agent's changes file by file, and see the pages it makes (artifacts) beside the chat.
Several sessions run side by side, each with a little critter showing what it's doing and
how tired it is, in workspaces and groups you make. Remote access (your machines from any
browser or your phone, with push notifications) is in preview: see
[Remote access](#remote-access-and-the-phone-preview).

```bash
npm install
npm run dev        # http://localhost:4545, UI hot-reloads
npm start          # build the UI, then serve it
```

Needs Node 23.6+ (it runs the TypeScript server directly) and the `claude` CLI, logged in.

## It runs on your Claude Code login, not the API

Every session is a real `claude -p --input-format stream-json --output-format stream-json`
process: the same headless protocol the Agent SDK uses, but driven by your own installed
Claude Code. It uses your subscription login, settings, CLAUDE.md, skills and MCP servers. The server
deletes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the child's environment, so
it can't fall back to per-token billing, and posts a warning in the transcript if Claude
ever reports a key-based auth source. The sidebar footer shows your plan's 5-hour and
7-day usage as Claude Code reports it.

## Replying

- **Comments in the margin.** Select text in any of Claude's messages and a comment card
  opens in the right margin, level with the passage, focused and ready to type, the way
  Marginer does it. The passage stays highlighted; hovering it lights up its card. Cards that would overlap stack
  downward, and the one you're typing in stays pinned to its passage. An empty card
  disappears when you click away; the X discards one. When the window is too narrow for a
  margin, cards sit under their passage instead. Selecting text just to copy it opens a
  card too, which vanishes as soon as you click elsewhere.
- **Seven kinds of content.** Claude is told (via `--append-system-prompt`) to mark its
  replies with XML tags on their own lines, and each kind looks different:
  - `<answer>`: the direct answer, marked in the accent colour; its first 180 characters
    are the text of the push notification;
  - `<details title="…">`: supporting detail, folded to its title;
  - `<consider title="…">`: an item that wants your attention, as an amber card with an X
    (dismiss) at the top and a Reply button at the bottom. `<consider … critical>` is red
    while it is open, and you must reply to it before you can send (at most one in a message);
  - `<ask id="…">`: a question with suggested answers to click, a text box, and an X;
  - `<run title="…">`: a command for you to run yourself (one that restarts Codinger, needs
    sudo, or is interactive), with **Run in Terminal** (macOS: a new Terminal window in the
    session's directory, via a self-deleting `.command` file, which closes itself when the
    command succeeds) and **Copy**;
  - `<draft id="…" title="…">`: text Claude wrote for you (a commit message, an email), in a
    box you edit in place or **Approve** as it is; it goes back with your next message;
  - `<review title="…">`: a request for your go or no go on the agent's changes, with the
    files it changed (see [Reviews](#reviews)).

  `<raise item="…"/>` shows an earlier item or question again, and "Raised again" on the old
  copy links to the newest one. `==text==` is a highlight, yellow or in the colour of an emoji
  right after the opening `==` (🔴 🟠 🟡 🟢 🔵 🟣). Sections render as the reply streams in. The older ` ```ask ` and `:::more` forms still
  parse. Parsing is in `shared/blocks.ts`.
- **Tasks.** For a dev server, a watcher or a long build, an agent calls `start_task`.
  Codinger runs the command in its own process group, with no time limit, and logs it to
  `~/.codinger/tasks/<id>.log`; it keeps running when the session sleeps or Codinger
  restarts. In `ps` its command line starts `: codinger-task <id> session <sid>`, and it
  and its children have `CODINGER_TASK` and `CODINGER_SESSION` set. The Tasks panel (the
  terminal icon at the foot of the sidebar) lists every task with its agent's critter,
  follows and searches its log, and stops it. The agent hears when a task ends: with its
  next message, in a turn of its own, or by stopping its turn, as it chose.
- **Done.** Items that are something to do (`<consider title="…" done>`, or any item with a
  `<run>` command) get a Done button, with room to say what went wrong; Claude gets one
  "Marked done" line. A command run from an item reports its exit code and output back
  (the Terminal script runs it under `script` and calls the server when it ends), and that
  result goes into the item's Done.
- **Reactions.** Move the pointer level with a paragraph or list item (over it, or in the left
  gutter) and your last-used emoji shows faintly at its left: click it to react, or press and
  hold (or drag up) for your most used emoji and let go on one, on + to search them all, or on
  the comment icon. An emoji on an empty comment card reacts to the selection instead. A
  paragraph can have several. Reactions stay at the left of their passage (the right margin
  is for comments with words); hovering one shows its passage, and clicking one, or a
  selection's highlight, opens that passage's comment card, where its reactions come off. A
  reaction inside an item to consider counts as a reply to it.
- **Live markdown.** Every input draws its markdown as you type, the way Obsidian does: bold
  is bold, code is boxed, headings are big, and the markers (`**`, `_`, `#`…) show only in
  the span or line the caret is in (`web/src/mdlive.ts`). Cmd+B, Cmd+I, Cmd+E (code),
  Cmd+Shift+X (strikethrough) and Cmd+K (link) wrap the selection, or unwrap it. Enter in a
  list item starts the next one. The inputs keep their own undo (Cmd+Z, Cmd+Shift+Z).
- **Sent replies stay put.** Sent comments stay in the margin as read-only cards; your sent
  message shows what you typed, with comments, reactions and answers folded into one line
  ("2 comments, 1 reaction").
- **Steps fold away.** Once a turn ends, Claude's in-between messages fold into the activity
  row ("2 updates · 3 edits"), unless they hold questions, items or comments. Settings has a
  switch to keep them in view.
- **Nothing slips past.** The Issues tab of the panel beside the session lists the open
  questions, items and reviews, to answer or dismiss there. Completed ones (answered or dismissed) fold into a group below,
  with what you replied, and carry a check or an X in the transcript. Hide the panel with
  its X or the header button; drag its edge to resize it.
  Commenting on an item, or on any text inside it, counts as replying to it. If you send
  while some are still open, the first Send only warns ("2 open", and the button reads
  **Send anyway**); the second sends. Claude gets one "Dismissed, no reply" line for
  everything you set aside, and one "Left open, no reply yet" line for the items you did not
  answer, which stay open.
- **In the sent message** each comment shows its quoted passage, each answer its question,
  and the dismissed items one line.
- **Files.** Drop, paste or pick any file and it goes into the session's directory, shown in
  the text as a pill (remove with ×, drag to move). Claude gets the path of each image too. A
  paste over 40,000 characters goes into `.codinger/pastes` in the session's folder and shows
  as a pill; a paste of 1,500 characters or more than 20 lines shows as one "Pasted text" pill.
- **Media from the agent.** A markdown image of a local file in Claude's message (a
  screenshot, a video, audio, a PDF, a page, any file) shows in place, from a copy in
  `~/.codinger/media`, so it stays after the file changes. You can react to it and comment on
  it as on a paragraph.
- **Images anywhere.** Paste, drop or attach images into a comment, an answer, or the
  composer. Each one sits in the text where you put it, as a small thumbnail (click for full
  size), and Claude gets text and images in that order. Large ones are scaled down before
  upload. In the text they are markdown image links (`shared/images.ts`).
- **Send.** One message carries everything, in reading order: each comment as
  `> quoted passage` + your note (Marginer's format), each answer, then the composer.
  Drafts survive a reload (localStorage). Hover a sent comment to darken its passage; click
  it to scroll there.

The anchoring (quote text plus which occurrence of it) is Marginer's own `anchor.ts`, vendored
in `web/src/vendor/anchor.ts` (from [huttj/marginer](https://github.com/huttj/marginer)). Each markdown block is its own anchoring root, so
cards inserted between blocks never shift a quote, and highlights are painted with the
CSS Custom Highlight API instead of DOM changes.

- **Edit, or delete from here.** Hover one of your messages for a pencil and a bin under it. Edit
  reopens it in place; Send drops it and everything after it, then sends the new version.
  The bin (click twice) just drops it and everything after. Claude forgets them too: the
  next start resumes its transcript cut just before that message
  (`--resume-session-at`, as a `--fork-session`, so the original stays in Claude Code's
  history). Files Claude changed after that point stay changed.

## Signing in

If Claude Code's login is missing (checked at start) or a turn fails because it expired,
Codinger runs `claude auth login`, which opens the sign-in page in your browser. A banner
shows while it waits, with the page's link and a box for the code that page shows if the
sign-in can't finish by itself. Once signed in, the message that failed is sent again in its
own place. Only a missing login at start or an auth failure starts it by itself (not again
within a minute of a sign-in that worked); the banner's Sign in button starts it any time. The code is in `server/auth.ts`.

## Where your notes came from

Settings keeps the history of the notes files you and Claude keep: `~/.codinger/AGENTS.md`,
your global `~/.claude/CLAUDE.md`, the lead's `LEAD_NOTES.md`, and any file you add there. Every
version is kept with who made it: you in Settings, a Codinger session (linked to the message
where Claude edited the file, with Edit/Write or a shell command naming it), a Claude Code
session elsewhere (found in its transcript), or someone outside. **Read** shows the file
rendered, each block and list item with a bar for how recently it changed (the latest change
tinted); hover for who and when, click for every change with links to the conversations.
**Edit** and **History** do what they say. The code is in `server/filehistory.ts`.

## Code

Commands, the files Claude writes or edits, `<run>` blocks and fenced code in messages are
syntax highlighted (highlight.js, common languages only: `web/src/highlight.ts`).

## Working on Codinger itself

Settings has **Offer to restart when Codinger's code changes**, off by default. With it on,
a banner appears when the server's code on disk is newer than the running server, and its
Restart button starts a new server in the background (log: `~/.codinger/server.log`). An agent
working on Codinger can turn it on with
`curl -X PUT -H 'content-type: application/json' -d '{"selfRestart":true}' http://127.0.0.1:4545/api/settings`.

## Sessions

- **New session** picks a directory from a dropdown of recent ones (from Codinger *and* from
  every Claude Code session on this machine), an in-place folder browser, or the native
  macOS folder dialog (**Finder…**). Under Advanced: the model and its version (the list
  also gets versions released after this build, from Anthropic's models page), the MCP
  servers with the tokens each one adds, Claude Code flags (`--effort`, `--chrome`,
  `--add-dir`, any flag you type), the workspace, and the session it is a sub-task of. A
  link can open the dialog with its fields filled in (`?new&cwd=…&title=…&prompt=…`).
- **⌘K** (Ctrl+K off a Mac) opens the command palette: the sessions (archived ones too), the
  artifacts, the tasks, the folders and the files of the open session. It also lists every
  Claude Code conversation on this machine that is not in Codinger, terminal ones included;
  a pick imports its transcript and continues it with `--resume`.
- **Slash commands:** type `/` in the composer for the session's commands with descriptions:
  built-ins, your skills, project commands. A message that is just a slash command runs it
  as if typed at the `claude` prompt (`/model sonnet`, `/clear`, `/context`, `/code-review`…).
  The few that only exist in the interactive terminal UI (`/doctor`, `/color`…) are left out.
- **Close** (header, or × on a sidebar row) ends the process and moves the session to
  Archived. **Reopen** brings it back; **Delete** removes it from Codinger (Claude Code keeps
  its own copy, so the palette still finds it).
- The sidebar and the lead view's board are resizable: drag the edge, double-click to reset.
- The sidebar shows the sessions of the workspace on view, in groups you make (see
  [Workspaces](#workspaces-groups-and-stars)); a session started as a sub-task of another
  nests under it.
- `/clear` gives Claude a new conversation id; Codinger follows it, so a later resume picks up
  the cleared conversation, not the old one.
- Thinking and tool calls between two pieces of Claude's text collapse into one line that
  counts them ("Thinking · 5 edits · 3 commands"); click it for the individual calls, and
  click a call for its input and output (edits show as diffs). While Claude works, the
  call in progress shows under that line.
- Permission requests arrive as cards: Allow, Always allow, or Deny with a reason Claude
  sees. Once answered, the card becomes a mark on its tool's line.
- Every session, the lead included, starts in **auto mode**, Claude Code's
  classifier-based mode that runs most commands without asking.
- The header has Stop (interrupt), the context gauge with **Compact**, a star, the button
  of the panel, and the **…** menu (press, drag and release to pick): the permission mode,
  **Autopilot…** (a goal and a budget in dollars or in a share of a limit; Codinger tells
  Claude to go on after each turn until the budget is spent or Claude stops), **Publish
  transcript…** (a read-only copy at `<hub>/s/<id>`; needs remote access), the session's notes, and
  Close.
- The process is started on the first message. Five minutes after a turn ends, an idle
  session's process exits on its own (`IDLE_SLEEP_MS` in `server/session.ts`), and the
  next message resumes it with `--resume`. A session never sleeps while it works, waits
  on a permission prompt, compacts, or has background commands or agents running. A
  server restart resumes the same way, so nothing is lost.

- **Notes.** Each session keeps notes in `.codinger/notes/<id>.md` in its folder (git
  ignores it): goal, decisions, state, open items, reminders. A new session can start from
  them, and Codinger brings them up to date from the conversation when the session is quiet.
- **Prompt cache.** A sidebar row shows a red snowflake when the session's prompt cache
  expired, so its next message costs more. Keep-warm (Settings → General) can keep caches
  warm for a set time.

### The critter

Each Claude dresses its own critter. Every session has Codinger's `set_look` tool
(pre-approved, served from Codinger's MCP endpoint alongside your own MCP servers), and a
session without a look is told to pick one early in its next turn: a colour, a hat, hair,
eyewear, a face, something at the neck, something to hold. The options are in
`shared/looks.ts`, the pixel drawings in `web/src/components/looks.tsx`.

Its pose is the status: walking while working, `!` when it needs a permission, `?` when it
asked you something (orange when it asked for a review), a green dot when it's your turn,
`×` on errors. A starred session's critter has a yellow aura, and a session that another
session started wears red shoes. Drag a critter from the session's header onto a group in
the sidebar to move the session there. A push notification shows the critter as its icon. Its face is the
context: eyes droop and it sweats past ~55%, it falls asleep past ~85%, and it greys
out as it fills. Tiredness is measured against at most 400k tokens even on 1M-window
models, since quality slips well before the window is full.

## Reviews

When the agent wants your decision on its changes, it writes a `<review title="…">` tag: what
it changed and why, its state (committed or not, deployed or not), what you must test, and
the files. The card has Reject and Approve for each file and for the whole review, and a note
box. Its line is orange until you decide, and the review counts as an open issue.

- A click on a file opens it in the Files tab. **Changes** shows the session's changes with
  the author of each line: this session, another session, or you. Codinger compares git's
  diff with the edits in the transcripts, and with the files before and after each tool call
  that can change them, so a change made with a shell command has its author too. An agent
  can name its own changes with `claim_changes`.
- Click a line number in the view of a file to comment on the line, with approve, reject or
  unsure.
- The agent gets one part of your message: "**Go** for the review …", the files you approved
  and rejected, and your comments on lines (`shared/review.ts`).
- A review closes by itself when git has no uncommitted changes in its files: the work was
  committed or thrown away.

## The panel beside a session

One panel with three tabs (the button in the session's header opens it; each session keeps
its own tab and width):

- **Issues**: the open questions, items and reviews, with the completed ones folded below.
- **Artifacts**: the pages the session made (see [Artifacts](#artifacts)).
- **Files**: **For review** (the files each turn changed, newest first, with Approve and
  Reject, and a note box for each turn), the files changed in this session with **Commit and
  push** (it asks the agent to do it), the folder as a tree, and the file you pick: markdown
  rendered, code highlighted, images and media shown, and its changes.

## Artifacts

An artifact is a page an agent makes in `~/.codinger/artifacts/<name>/`: `index.html`, its
data in `data/`, `artifact.json` (title, slots, bindings, sources) and `instructions.md` for the
next agent. Agents make one for a chart, a table to explore, a dashboard or a small tool, and
call `show_artifact` to show it beside the session. A separate local host serves the pages,
and the page reads its data with `prolifica.data('<slot>')`.

- **Versions:** one for each turn that changes the page (a change to the data alone updates
  the last one). A picker lists them with when and which session made each.
- **Comments:** turn on comment mode with the button, or tap Option alone. A click on a word
  comments on the word; a click elsewhere comments on the nearest mark (an element with
  `data-pid`, `aria-label` or `data-label`, or a paragraph, heading, cell…). A selection
  comments on the text. The agent gets `[artifact <name>, element <where>]` and what the
  element says, then your note.
- **Chat:** each artifact has a chat button; the first message starts a session in the
  artifact's folder.
- **In a message:** `![caption](artifact:<name>@<n>)` on a line of its own shows a card for
  that version.
- **Stars** mark the artifacts you want at hand, in the list and in the pane.
- **Publish** sends the page, its data, its sources and its instructions to
  [Prolifica](https://prolifica.app), where other people run the same page on their own data.
  It can add a version or replace the last one, and shows its progress in a toast.

## Workspaces, groups and stars

A workspace is an area of work kept apart, one level above the groups: the selector at the
top of the sidebar lists them, each with an icon and its count of sessions. In a workspace,
you make the groups: drag a session (or its critter) onto a group, or right-click it to move
it; **+ New group** makes one. Each workspace keeps its own order and sizes of the sidebar's
panes. Star a session (right-click, or the star in its header) to put it first in its group.

## Sessions that work together

Every session has Codinger's tools for the others: `list_sessions`, `read_session`,
`send_message` and `reply`, `spawn_session` (a child for a separate piece of work), and
`archive_session`. A session's inbox is open unless it closes it with `set_inbox`. Some
messages wait for your yes or no in the sender's session, with Send, Do not send and a
note: a message to an archived session, to a session in another workspace, or to a session
whose prompt cache expired with a context at or above the size in Settings. An agent can
link to another session with `[title](session:<id>)`.

## Remote access and the phone (preview)

**Not open to everyone yet.** The hub is a Cloudflare Worker in `remote/` with one owner.
The maintainer's copy runs at web.codinger.app, and it signs in only the addresses in its
`ALLOWED_EMAILS`. To use remote access yourself, deploy your own copy of `remote/` (with your
own domain, `ALLOWED_EMAILS` and mail sender in `remote/wrangler.jsonc`) and give its address
in Settings → Remote access, or in `CODINGER_REMOTE_HUB`. There is no guide for that yet.

Settings → Remote access connects a machine to the hub. You approve the machine with a code
there, and sign in with a link sent by email. Then the hub shows the
sessions of all your connected machines, each machine in its own pane of the sidebar, and
`<hub>/m/<machine>/` serves one machine's own page. Each machine chooses what the
other machines and the web can see and do on it (Sharing: nothing, everything, or for each
caller). Artifacts open on a host of their own (`artifacts.codinger.app/m/<machine>/…` for the
maintainer's hub).

On a phone the page has its own layout: a swipe from the left edge shows the sessions, menus
open with press, drag and release, and a fast circle drawn with one finger opens the palette.
**Push notifications** come through the hub: when a turn ends with something for you, the
push gives the start of the last `<answer>`, or the open questions, with the critter as its
icon. Agents can also call `notify_user`, `ask_user`, and `schedule_ask` (a question at a time
each day). On an iPhone, add the page to the Home Screen first: Safari has web push only for
a web app there.

## Cost, limits and estimates

Codinger keeps a usage ledger: the cost of each session at API prices, its subagents
included, for each day and each machine (the machines sync their ledgers through the hub).
Settings → Plan and cost shows it as line graphs or tables, with where the work went. The
sidebar shows your plan's 5-hour and weekly limits from Claude Code's reports.

Agents give estimates in agent time and dollars. `save_estimate` saves one before the work
and `save_actual` after it; Codinger measures the active time (only the session's turns) and
the cost between the two. Settings → Estimates lists them with the ratio, and every session
prompt gives the medians, so the next estimate takes them into account. `read_spend` shows a
session what it spent.

## Updates

Every 10 minutes, and at start, the server fetches `origin/main`. When this checkout is
behind, the page asks first (Settings → General → Updates from GitHub: ask first, always or
never). On yes, when the checkout is on `main` with no commits or changes of its own, it
fast-forwards once no session is working, runs `npm install` when the packages changed, and
restarts.

## The lead agent

The **Lead** view shows every session as a card beside a chat with a separate
Claude Code session whose only tools are its notes and a small MCP server Codinger hosts:

| Tool | |
|---|---|
| `list_sessions` | status, context use, open questions, tail of the last message |
| `read_session` | condensed recent transcript, capped by `max_chars` |
| `send_to_session` | message a worker. Lands in its **inbox** for you to Send / Edit / Dismiss, unless **Auto-send** is on |
| `spawn_session` | start a worker in a directory, optionally with a first prompt |
| `compact_session` | `/compact` a worker that's getting heavy |
| `interrupt_session` / `close_session` | stop a turn / archive a finished worker |
| `find_past_sessions` / `resume_past_session` | search all Claude Code history and bring a session into Codinger |

Because workers are full Claude Code sessions, `send_to_session` with just a slash command
runs it there. The lead can't change permission modes; that stays with you.

Each message you send it carries a one-line-per-session `<board>` snapshot, so it rarely
needs to call anything just to know what's going on.

**Keeping its context small:** it runs with `--strict-mcp-config` (none of your other MCP
servers), only Read/Write/Edit/Glob/Grep, and `--autocompact 200k`. It keeps durable notes
in `LEAD_NOTES.md` in its working directory, so **Fresh start** (a new conversation) costs
nothing it meant to remember.

## AGENTS.md: instructions for every session

`~/.codinger/AGENTS.md` is added to the system prompt of every session, workers and the lead
alike. Edit it in **Settings** (the gear at the bottom of the sidebar). The first run
creates it with the rules of ASD-STE100 Simplified Technical English for the text Claude
writes to you. (How to mark the four kinds of content is Codinger's own prompt, in
`server/prompts.ts`.) It is read
when a session's process starts, so an edit reaches a running session the next time it
wakes from sleep.

## Where things live

`~/.codinger/` (override with `CODINGER_HOME`): `AGENTS.md`, `sessions.json`, one append-only
`events/<id>.jsonl` per session, pasted `images/`, `media/` (copies of what agents show),
`artifacts/`, `tasks/` (task logs), `archive/` (a slim copy of every Claude Code transcript
and the usage ledger), and `lead/` (the lead's working directory). Claude Code keeps its own transcripts as usual, so any session can also
be picked up with `claude --resume`.

## Safety

The server listens on 127.0.0.1 only. It rejects requests whose `Host` or `Origin` isn't
itself, so a web page you visit can't open the WebSocket or call the API and run
Claude in your directories. The MCP endpoint's path includes a random token that changes
on every server start.

Remote access is off until you connect a machine. A connected machine opens a connection to
the hub; it does not listen on the network. The hub passes the requests of your signed-in
browsers and of your other machines to it, and the machine's Sharing setting decides what
each of them can see and do.

## Layout

```
server/index.ts     HTTP + WebSocket, session registry, lead tools, Vite in dev
server/session.ts   one claude process: stream-JSON in/out, permissions, status, context
server/mcp.ts       minimal MCP-over-HTTP (JSON-RPC, no SSE)
server/history.ts   Claude Code's own history: list, import a transcript, browse folders
server/prompts.ts   what workers and the lead are told
server/artifacts.ts artifacts: the host, versions, publish to Prolifica (prolifica.ts)
server/changes.ts   who changed each line of a file (reviews, the Changes view)
server/remote.ts    the connection to the hub; sharing.ts decides what each caller may do
server/costs.ts     the usage ledger and costs; estimates.ts, spend.ts, meter.ts (limits)
server/tasks.ts     long-running commands that agents start
server/update.ts    updates from origin/main
server/agentsmd.ts  the global AGENTS.md: defaults, reading, editing
shared/             types and ask-block parsing used by both sides
web/src/            React UI: store.ts (state + socket), anchoring.ts (Marginer), components/
remote/             the hub for remote access (a Cloudflare Worker with one owner): sign-in, machines, push
site/               the codinger.app landing page with live demos (static; `npx wrangler deploy` from site/)
tools/demo-home.mjs made-up sessions in a throwaway CODINGER_HOME, for screenshots of the real app
tools/og-image.sh   renders site/og.png (the link preview) from the page with headless Chrome
```

## License

MIT. See `LICENSE`.
