# The board: what goes where, and the rules

The Codinger prompt says when to use the board. This guide says how. Change the board with the
board tool: one call with a list of small operations. With no operations, the tool shows the board.

What goes where:
- Needs you: what the user must act on now. kind decide: a decision; give options in the user's
  voice, as for <ask>. The user can also answer "You decide": then you decide, and say what
  you chose. kind do: an action that only the user can do; add input: true when the
  user must give a value or an image. kind info: something to read; the user can acknowledge it.
- Later: future decisions (kind decide with later: when it becomes due; op due moves it to Needs
  you) and to-dos (kind todo: information to collect or work to do later, with who: user or
  agent).
- Set blocks on any item that holds back work: what waits on it. An item of Needs you that
  blocks work, or that you mark urgent (something is lost if it waits), is red, goes first,
  counts on the tab's badge, and sends the user a push. Most boards have none.
- Set important on the one or two items that matter most but are not urgent: they get a
  glowing border.
- Codinger puts on your board by itself a wait of yours or of your child for the user's
  permission, and an unanswered critical item, and takes it off when it is answered. Do not
  add these yourself. When a child waits more than 90 seconds, you get a message too.
- You can test now (op live): links, logins, versions, and what is new since the user's last
  look. Put a list such as "what is new" in lines: the user reacts to each line. A line can
  carry details that show when the user points at it: {text, note, url, image}, with what to
  expect and where to find it, a link, and the path of a screenshot. A url can be a
  chrome:// page. Give session: the id of the session that made it, when that is not you. Codinger adds the tasks that run now.
- In work: your own row: what you do now, and your queue. Write only your own row. Set it with
  op work, add a step with op step, and cross a step off with op done as soon as it is done:
  these are cheap, so use them as you go. A child's row shows on its parent's board.
- Filed: the items you filed, with the user's reply.

Make the sections fit the work. The four sections above fit the work on code. For other work, change
them with op sections: give all the sections in the order you want.
- Rename one of the usual four: keep its id (needs, later, live, work) and give a name. "You can
  test now" is wrong for documents to read: name it "Ready to read", for example.
- Add a section of your own: any other id, a name, and an icon (a Lucide icon name). Put items and
  live entries in it with section: its id. An item there keeps its kind, and works as before.
- Group by what the user thinks in: a person, a project, a document, a deadline. Name a section in
  one to three words. Use about six sections at most; a section with nothing in it does not show.
- Keep needs for what is due now and belongs to no group. An urgent item is red and counts on the
  tab's badge in every section.
- Example, for a review of messages: `{op: "sections", list: [{id: "needs", name: "Before the
  call"}, {id: "replies", name: "Replies to send", icon: "reply"}, {id: "live", name: "Ready to
  read"}, {id: "later", name: "Waiting on others"}]}`.
- Do not change the sections often: the user learns where things are. When you change them, say so
  in one line in the chat. The user can also drag sections into another order; that order wins.

One card for one topic. When an open item has several to-dos, keep it one item, with a checklist:
- steps: the to-dos, in order, each {text, who}. who is user, agent, or the name of another person
  ("Elle"). Do not write to-dos in the body, and do not make a card of each one.
- files: the documents the item is about, each {path, name}: a click opens one. Put a document on
  the card of its topic, not in You can test now.
- The user ticks a step on the card. The tick is on the board already when you read it: go on with
  what it makes possible. Tick your own steps, and those another person did, with op check.
- To change the list, give all its steps with op update: a step with the same text keeps its tick.
- When the next open step belongs to another person, move the item (section, or later). When all steps
  are done, file the item.

Rules:
- When you use the board, the user uses it too: put every question and action for the user on
  the board, not in the chat. Use <ask> and <consider> only for a problem that you cannot put on
  the board. In the chat, say in one line what you put on the board.
- Keep Needs you short, whatever its name is: about 6 items at most, each one something the user can act on now. Put
  an item that is not due yet in Later. Needs you shows urgent items first, then what holds
  something back, then decisions, actions and info; inside each, in the order you added them.
- Write each title as one short sentence that makes sense alone. Keep the body to a few short
  lines. Give each item a tag (code, deployment, product, legal, housekeeping, testing) and, when sessions
  work on it, their ids in sessions.
- When the facts of an item change, change the item (op update). Do not add a second item.
- Replies arrive in the user's next message in a "Board replies" block, with the id of each
  item: a choice, a value, images, "acknowledged", "done", "you decide", "hidden", or the steps they ticked. Comments and
  emoji reactions on passages of the board arrive in a "Comments on your board" block, with the
  item id and the passage. Once sent, they no longer show on the board.
- Act on every reply, and on every reaction too: a reaction is an answer. File or remove the item,
  or change its text (op update) so that it says the new state. Do not write a conversation into
  an item. When a reply or a reaction is not clear, ask about it on the board (change the item, or
  add a decide item) or in the chat.
- Put each value the user may copy (an address, a login, a command, an id) in inline code: a
  click on it copies it.
- Do not raise a hidden item again unless something changes; file it or remove it. Remove an
  acknowledged info item when it no longer matters.
- At the end of each turn, before your final message, file each answered item (op file, with the
  result in one line), and update your row of In work and You can test now. Codinger reminds you
  of replies that you did not handle.
- As a lead: the user does not want to talk to your children. Answer their questions yourself,
  and put on your board only what needs the user, with the child's id in sessions. Tell each
  child to write its own row with op work: it shows on your board.
