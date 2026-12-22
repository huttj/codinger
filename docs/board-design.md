# Board: design (draft 1, 2026-12-09)

A **Board** is a tab beside each session. It shows only what the user must attend to now. The
agent keeps it up to date with a tool. The user reads all of it and answers all of it. Old items
go to a history ("Filed") that stays available.

Source: the hand-built board of the lead session `dac02088`
(`~/.codinger/artifacts/chloe-swarm-board/`) and Joshua's 10 notes on it.

## 1. The tab

- Order of the tabs: **Board**, Issues, Files, Artifacts.
- The tab shows a count: the open items of "Needs you" (the same pie of colours as Issues).
- Every session shows the tab. Each agent uses its board at its own discretion; a lead uses it
  always. An empty board shows an **Ask for a board** button: it adds a note to the next send that
  asks the agent to keep a board.

### Layout (to try, from Joshua's notes)

- In a wide pane, two columns: decisions on the left, to-dos on the right. In a narrow pane,
  one column. Left: `decide` items, then future decisions. Right: `do` items, then to-dos.
  `info` items go across the top, because they are short after an Acknowledge.
  "You can test now", "In work" and "Filed" go across the full width below them.
- Main text at the size of the chat text (13px), with compact padding.
- A corner radius of 4px on cards, chips, inputs and buttons (style guide, section 9).
- Cards: a little less vertical padding than horizontal padding.
- Queue lists ("In work"): more space between the list items.
- All normal text is dark. Only text that does not matter now (an acknowledged item, a filed
  item) is muted.
- Each item can have a category pill with an icon: `code`, `deployment`, `product`, `legal`,
  `housekeeping` (the agent can also give another short word).
- Each item can name the sessions that work on it. The card shows each one as a session link
  with its critter; a click shows that session.

## 2. Sections

1. **Needs you**: items to act on now. Three kinds:
   - `decide`: a decision. Suggested answers show as chips. A pick works as an answer to an
     `<ask>` does today (note 10). The user can also write text.
   - `do`: an action that only the user can do. With `input`, the item has its own box for
     text and pasted images (note 9).
   - `info`: something to read (note 6). An **Acknowledge** button shrinks it to its title in a
     soft colour. It stays until the agent removes it (note 7).
   - Every item has **Hide** (note 8) and **Comment** (note 5).
2. **Later** (replaces "Waiting", note 2):
   - **Future decisions**: `decide` items with `later` ("When the pull request is ready").
     They move to "Needs you" when the agent says they are due.
   - **To do**: `todo` items: information to collect, or things to do later, for the user or
     for the agent. With `blocks` ("Holds back: the Swarm card"), the item shows a flag and goes
     to the top.
3. **You can test now** (note 4): links, logins, versions, "new since your last look". The agent
   writes these entries.
   - Below them, a closed part **Running now**: the tasks of this session and of its children,
     from Codinger's own task list, each with its port as a link and a link to its log. The agent
     does not write this part.
4. **In work**: one row for each session: what it does now, and its queue. Each session writes
   only its own row. Codinger adds the live status of each session (busy, waits for the user,
   idle), and a link to it.
5. **Filed** (closed by default, note 3): answered and finished items, newest first. Each has the
   result in one line, a quote of the user's reply (text or emoji), and a link to the message in
   the transcript where the reply is.

The agent can rename and reorder these sections (not Filed), and add its own, with op `sections`
(2026-12-22). `Board.sections` keeps the list; an item or a live entry names a section of
the agent's in `section`. Codinger's own sections keep their ids, and show at the ends when the
agent left them out and they have content, so no item is ever out of view.

An item can have a checklist (`steps`: text, who, done) and `files`. The user ticks a step on the
card: a draft of its own (`act: 'tick'`), beside a reply on the same item. The server puts the
tick on the board when the message goes (`recordReplies`); it does not ask for an answer.

## 3. Thread on an item (note 5)

A comment on an item goes to the agent of the board, with the item's id. The agent answers with
the tool, and the answer shows under the item, as a short thread. No separate "board agent" in
the first version: the lead agent has the context, and a second agent would need it relayed.

## 4. Data model

One board for each session, stored as one JSON file for each session in `~/.codinger/boards/` (written safely, as the other stores are).

```ts
type Board = {
  title?: string
  updated: number
  items: BoardItem[]          // needs you + later
  live: LiveEntry[]           // you can test now
  work: Record<string, WorkRow>   // key: session id (this session and its children)
  filed: FiledItem[]
}
type BoardItem = {
  id: string; kind: 'decide' | 'do' | 'info' | 'todo'
  title: string; body?: string; options?: string[]; input?: boolean
  later?: string          // decide: not due yet, and when it becomes due
  who?: 'user' | 'agent'  // todo: who does it
  blocks?: string         // what it holds back
  tag?: string            // category: code, deployment, product, legal, housekeeping, or another word
  sessions?: string[]     // ids of the sessions that work on it (shown with their critters)
  since: number; changed: number
  thread: { from: 'user' | 'agent'; text: string; t: number }[]
  user?: { ack?: number; hidden?: number; reply?: Reply }   // set by the page
}
type LiveEntry = { id: string; label: string; value: string; url?: string; note?: string }
type WorkRow = { now: string; next: string[]; t: number }
type FiledItem = { id: string; title: string; result: string; quote?: string; source?: string; t: number }
```

## 5. The agent's tool: `board`

One tool with a list of small operations, so a turn changes the board in one call (lesson from
the swarm: no rewrite of a whole document). With no operations, it returns the board in short
form, with the user's state of each item (acknowledged, hidden, answered and not filed).

| op | what it does |
|---|---|
| `add` | adds an item, or replaces the item with the same id |
| `update` | changes some fields of an item; the page marks it "changed" |
| `due` | moves a future decision to "Needs you" |
| `reply` | adds the agent's answer to the thread of an item |
| `file` | moves an item to Filed with `result`; Codinger adds the quote and the link when the reply came from the board; the agent gives `quote` and `source` when it came from the chat |
| `remove` | deletes an item with no history (an acknowledged `info`, an item that no longer applies) |
| `live` / `unlive` | adds, replaces or removes an entry of "You can test now" |
| `work` | sets this session's own row: `now`, `next[]` |
| `title` | sets the title of the board |

A child's `work` operation writes its row on its own board and on its parent's board, so the lead
does not relay it.

## 6. How replies come back

The page saves each action on a board item (a pick, text, pasted images, Acknowledge, Hide, a
comment) as a draft, as it does today for an answer to an `<ask>`. The board has its own **Send**
button with the count of drafts to send; it is the same queue and the same count as the chat's
Send. They go to the agent in one block in the user's next message:

```
**Board replies:**
- `profile-speed` ("How fast should the extension read one profile?"): Chose: Faster
- `attention-minutes` ("Send today's work minutes"): 412 minutes [image 1]
- `small-window`: acknowledged
- `unipile-visit`: hidden
- `wait-for-042`, comment: "Can 0.4.2 ship without the badge?"
```

At the end of a turn, Codinger checks for items that have a reply but are not filed. It adds a
line to the next message: `[Codinger] Board items answered but not filed: profile-speed.`
The agent then cannot forget them for long (lesson from the swarm).

## 7. Board items and chat items

The aim is one system, not two that disagree.

- A session that uses its board does everything through the board. It uses `<ask>`,
  `<consider>` only for a problem that it cannot raise on the board. This applies doubly to a
  lead.
- A session with no board uses `<ask>`, `<consider>`, `<review>` as today; the Issues tab keeps them.
- The board shows only board items, not the open chat items.
- The chat names a board item with a link, `[title](board:<id>)`. A click opens the Board tab on
  that item.
- Children: the lead's board does not show the children's items. The lead resolves what it can,
  and puts on its own board, for the child, only what needs the user (with the child in
  `sessions`).

## 8. System prompt text (draft)

Every session gets the short form. A session with children gets the last paragraph too.

```
## The board
Each session has a board: a tab beside the chat, before Issues. It shows the user only what
they must attend to now. The user reads all of it and answers all of it. Keep it up to date
with the board tool: one call with a list of small operations.

Sections and what goes in each:
- Needs you: what the user must act on now. kind decide: a decision; give options in the
  user's voice, as for <ask>. kind do: an action that only the user can do; add input: true
  when the user must give a value or an image. kind info: something to read; the user can
  acknowledge it.
- Later: future decisions (kind decide with later: when it becomes due) and to-dos (kind
  todo: information to collect or work to do later, by the user or by you). Set blocks to
  what a to-do holds back; it then goes to the top.
- You can test now (op live): links, logins, versions, and what is new since the user's last
  look. Codinger adds the tasks that run now.
- In work (op work): your own row: what you do now, and your queue. Write only your own row.
- Filed: answered and finished items.

Rules:
- When you use the board, the user uses it too: put every question and action for the user on
  the board, not in the chat. Use <ask> and <consider> only for a problem that you cannot raise
  on the board. In the chat, name a board item with a link: [title](board:<id>).
- The user can ask for a board. When you get that request, start one at once.
- Keep Needs you short: about 6 items at most, each one something the user can act on now. Put
  an item that is not due yet in Later.
- Write each title as one short sentence that makes sense alone. Keep the body to a few short
  lines. Give each item a tag (code, deployment, product, legal, housekeeping) and, when
  sessions work on it, their ids in sessions.
- When the facts of an item change, change the item (op update). Do not add a second item.
- Replies arrive in the user's next message in a "Board replies" block, with the item id: a
  choice, text, images, "acknowledged", "hidden", or a comment. Answer a comment with op
  reply: the answer shows under the item.
- Do not raise a hidden item again unless something changes. Remove an acknowledged info item
  when it no longer matters.
- At the end of each turn, before your final message, file each answered item (op file, with
  the result in one line), and update your In work row and You can test now. Codinger reminds
  you of answered items that you did not file.

When you lead child sessions, always keep a board: it is your main way to talk to the user. The
user does not want to talk to your children. Answer their questions yourself, and put on your
board only what needs the user, with the child's id in sessions. Tell each child to write its
own In work row with op work: it shows on your board.
```

## 9. Build order

1. Server: table, `board` tool, events to the page, the end-of-turn check, the prompt text.
2. Page: the Board tab with the five sections, the actions on items, the replies as drafts.
3. "Running now" from the task list; the child rows on the parent's board.
4. `board:<id>` links in messages (not built yet: the prompt asks the agent to say in one line what it put on the board).

## 10. Answers (Joshua, 2026-12-09)

- `send`: with the chat's Send; the board also has a Send button with the same count.
- `chat-items`: the board shows only board items; a session that uses the board uses it for
  everything.
- `tab-when`: every session shows the tab; an empty board shows "Ask for a board".
- `child-needs`: no; the lead forwards what needs the user.
