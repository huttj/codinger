# Encryption through the hub, and local apps: design (draft 2, 2026-12-24)

Two features for remote access:

1. **End-to-end encryption.** A setting with two levels, "Enabled" and "Required for everything". The hub
   passes on encrypted data that it cannot read.
2. **Local apps.** A session can open one local port of its machine to you, for example
   `localhost:3000`. You approve it first.

Section 8 has the order of the work and the results. Section 9 lists the decisions.

## 1. What happens today

TLS protects the data between a browser and the hub, and between the hub and a machine. The hub
itself holds the plain data in memory while it passes it on. Its code does not store or log it.

The hub also tells a machine who asks, and the machine believes it. So a person who controls the hub,
or who steals a sign-in cookie, can use your machines as you.

## 2. Threat model

With the level "Required for everything":

| Who | Can | Cannot |
|---|---|---|
| A person who reads the hub's memory or traffic | See names, sizes and times (section 6) | Read the content |
| A person who changes traffic at the hub | Delay it, drop it, or cut the connection | Change it, repeat it, or act as you |
| A person with your sign-in cookie or your mail | See the list of your machines | Reach a machine: that needs a paired key |
| A person who controls the hub at the time of pairing | Try to put their own key in between | Get past your comparison of the codes, except with a chance of 1 in 1,000,000 for each try |

With the level "Enabled", the first two rows are true only for paired browsers and machines. An unpaired
browser still works in plain form. So a stolen sign-in cookie, or a person who controls the hub, can still
use your machines as now. That is the cost of a level that never locks you out.

Encryption does not protect against these at any level:

- **Changed page code.** The hub serves the page. A person who controls the Cloudflare account can
  change the page so that it leaks data. You accepted this limit. Local Codinger does not have it,
  because your machine serves that page.
- **A computer that is not safe.** This is true for a paired browser and for a machine. An agent runs as
  you, so an agent that wants to do harm can read the machine's key file.

## 3. The protocol

I will use the **Noise Protocol Framework**, and not a protocol of my own. WireGuard and WhatsApp use
it too. The variant is `Noise_IK_25519_AESGCM_SHA256`: X25519 for the key agreement, and AES-256-GCM for
the data. WebCrypto has all its parts, in Node and in browsers (Chrome 133, Firefox 130, Safari 18.4).
There are published test vectors for it. It needs no new package.

**Keys.** Each machine and each browser has one permanent key pair.

- The browser makes its private key as "not extractable" and keeps it in IndexedDB. Page code can use
  the key but cannot read it.
- Safari 26.6 loses an X25519 key that it saves in IndexedDB: the save gives no error, and the read gives
  nothing. So there the browser saves the key encrypted, with an AES key that is not extractable. This is
  a little weaker: page code that somebody changed could copy the private key. In Chrome it could only
  use the key while the page is open. If you remove the browser from the list, a copied key stops.
- The machine keeps its key in `~/.codinger/`, in a file that only your user can read.

**One tunnel.** The browser opens one WebSocket to each machine through the hub. All requests, answers
and live events go through it as encrypted messages. I prefer this to the encryption of each HTTP
request, for three reasons:

- The hub does not see addresses, file names or methods. It sees one connection.
- The messages are in order, so the nonce is a counter. A nonce is never used two times with one key.
- A repeated, lost or changed message fails its check, and the tunnel closes.

**New keys for each connection.** Each tunnel starts with a handshake that makes new keys. A key that
somebody steals later does not open old traffic. A tunnel lasts 24 hours at most.
The machine does nothing until the handshake is complete, so a repeated first message has no effect.

**Big answers.** An answer goes in parts of 64 KB, and small answers can go between them. The page
confirms parts inside the tunnel, so a fast machine does not fill the hub's memory. This replaces
`PART_BYTES` and the hub's acks for this traffic. The machine compresses text before it encrypts it,
because Cloudflare cannot compress encrypted data.

**Who asks.** The machine takes the caller from the paired key, not from the hub. Your sharing
settings then apply as they do now.

**Between machines.** The same type of tunnel carries messages, files and session lists between two
machines. When you use local Codinger to see another machine, your local machine makes the tunnel.

**The hub.** It passes the tunnel on as an ordinary WebSocket channel, which it can do today. It
stays a relay.

## 4. Pairing, as you see it

You pair each browser once. You approve it on a page that you already trust: local Codinger on one
of your machines, or a browser that is already paired.

1. On the trusted page, open Settings → Remote access and click **Pair a browser**.
2. In the new browser, open https://web.codinger.app/ and sign in. Codinger shows a code:

   ```
   Pair this browser
   Compare this code with the code in Codinger on MacBook Pro.

            482 913

   [ The codes match ]   [ They are different ]
   ```

3. The trusted page shows its code, the browser's name and the time.
4. If the codes match, click **The codes match** on both pages. Then the browser is paired.
5. If they are different, click **They are different**. Codinger saves no key, and tells you what it means.

Each side must fix its random value before it sees all of the other side's values, as in Bluetooth
pairing. So an attacker cannot search for a key that gives the same code. Pairing is open for 5 minutes
after your click in step 1, and it stops after 3 tries.

### Do all machines have to sync with each other?

No data syncs. The only thing that machines share is a small **list of trusted devices**: the name and the
public key of each paired browser and machine. The hub cannot read or change it.

- **Trust goes both ways.** One pairing lets each side check the other. The tunnel then carries data in
  both directions.
- **One comparison adds one device.** You compare a new browser or machine with any one trusted machine. That
  machine tells the others through their tunnels, and gives the new device their keys. With three machines
  and two browsers, you compare four codes in total, not one for each pair of devices.
- **No main machine.** Each machine keeps its own copy of the list. A machine that is off line gets the
  changes when it connects again.
- **Tunnels open only when necessary.** Two machines that never talk to each other open no tunnel, except to
  pass on a change of the list.
- **Limits stay.** A machine accepts a new device from another machine only if its sharing settings give
  that machine "everything". If not, you compare a code there too.
- **An unpaired machine still works.** At the level "Enabled", it connects without encryption, as now.

### Remove a browser, and a lost key

**Remove a browser.** Settings → Remote access lists all paired browsers and machines, with the date of
the last use. **Remove** closes its tunnels at once and tells the other machines. A machine that is
off line hears it when it connects again. Until then, that machine still accepts the removed browser.

**A lost key.** Pair again, and remove the old entry. A browser loses its key in these cases:

- You clear the browser's data.
- Safari deletes the data of a site after 7 days of Safari use without a visit to that site. An
  app on the Home Screen does not have this limit.

On an iPhone, Safari and the Home Screen app do not share keys. Each needs its own pairing.

If you are away from your machines and have no paired browser with you, you cannot pair a new one. At the
level "Enabled" you still have Codinger, without encryption. Only the things that you marked "encrypted
only" (section 5) wait until you pair again. At the level "Required for everything", you have no access
to that machine through the hub until then.

## 5. The setting: two levels

Each machine has its own setting, in Settings → Remote access. If two machines have different levels, the
stricter level applies between them.

| | Off (the default) | Enabled | Required for everything |
|---|---|---|---|
| Paired browser or machine | Not encrypted | Encrypted | Encrypted |
| Not paired | Not encrypted | Not encrypted, with an open lock | Refused, with a button to pair |
| A thing marked "encrypted only" | Cannot be marked | Paired devices only | Paired devices only |

**Encrypted only.** At the level "Enabled", you can mark one local app, one artifact or one session as
"encrypted only". An unpaired browser sees its name and a **Pair this browser** button, but no content. Push
notifications for it say only "A session needs you" until step 4.
This mark prevents a mistake: sensitive data does not go through the hub in plain form because you opened it in
the wrong browser. It does not stop an attacker who uses your account from an unpaired browser, because
that person could ask an agent for the data. Only "Required for everything" stops that.

**No silent fallback.**

- The page shows a lock for each machine: closed when it is encrypted, open when it is not.
- A paired browser does not go back to a plain connection by itself. If the tunnel fails, you see an error
  with **Try again** and **Continue without encryption**. The second button lasts until you close the page. It is not there
  at the level "Required for everything".
- If a browser loses its key, it is an unpaired browser. It shows the open lock and offers to pair.
- A machine with an older Codinger version shows the open lock and "Not encrypted: update Codinger there".
- The machine enforces the rules. At "Required for everything", it refuses each plain request, and sends only
  the page's own files (HTML, scripts, styles), which hold no data of yours.

**Who can change the level.** You can change it on the machine, or in a paired browser. An unpaired browser
cannot. Before you choose "Required for everything", Codinger shows which of your browsers and machines
are not paired and will lose access.

**Agents.**

- The session prompt says when to check. Each session gets the level with its next message, and again after each change.
- A new tool, `hub_encryption`, tells an agent the level now, and if its session is "encrypted only".
- With the same tool, an agent can ask you to turn encryption on, or to mark its session, app or artifact
  "encrypted only". You see a block with its reason, and **Yes** and **Not now**, as for `start_session`.
- The prompt tells agents to ask before they show sensitive data, and never to change the setting
  themselves. The tool cannot change it.
- This prevents mistakes. It cannot stop an agent that breaks the rules on purpose, because an agent
  runs as you. So Codinger shows each change of the setting on all your pages.

## 6. What is covered

This table is for a paired browser or machine, at "Enabled" or "Required for everything".

| Traffic | Covered? | How |
|---|---|---|
| Sessions, messages, API, live events | Yes | The page sends them through the tunnel |
| Images, video, PDFs, files in a new tab | Yes | A service worker gets them through a tunnel of its own |
| HTML pages that an agent shows | Yes | The page loads them first, then shows them. A service worker does not see this type of frame |
| Artifacts | Yes | Section 7 |
| Messages and files between machines | Yes | The machines' own tunnel |
| Local apps | Yes | Section 7 |
| Push notifications | Yes, from step 4 | The machine encrypts the text for each browser. Before step 4, a push says only "A session needs you" |
| Published transcripts (`/s/…`) | **No** | They are public on purpose |
| The sign-in, and your mail address | **No** | The hub must check them |
| The page's own code | **No** | It holds no data, but see section 2 |

The hub can still see:

- the names of your machines, and which ones are on line
- which browser connects to which machine, when, and from which IP address
- the size and time of each message
- the public keys of the machines
- the address of the Codinger page when you load it: the id of the open session, or the name of an artifact that you open alone
- when you open a local app, and its random id, but not its name or port

## 7. Artifacts and local apps

### The limited key

An artifact or an app must not get your browser's key, because its scripts could then use your
whole machine. So its frame makes a key pair of its own. The Codinger page around it tells the machine,
through the tunnel: "this key can read artifacts" or "this key can use app X". The machine refuses
all else for that key. The key ends after 12 hours.

A service worker on that web address uses the limited key. It gets each file through the tunnel, so
the hub cannot read any of them. All artifacts still share one web address, as they do now.

### How you open an app

1. A session calls a new tool, `open_app`, with a port, a name and a reason.
2. You see a card with the name, the port and the program that listens there. It also says "Read only
   (GET)" or "Can also change data", and it has a box **Encrypted only**. The agent can ask for that box. You choose **Open** or **Do not open**.
3. The app shows in the preview pane, or alone in a Codinger tab. On a phone it fills the screen. The picker
   of the pane lists the open apps of the session, then those of the other sessions in its workspace.

A session can also give a **start command** and its folder. The card shows both, so your Open allows
the start too. When nothing listens on the port, the pane shows **Start**. Codinger then runs the command
as a task of the session, with no agent turn. The page sends no command, only "start". A caller needs
write access to the session. Another command needs another `open_app`, and so another card.

Local apps follow the setting. In a paired browser, the app goes through the tunnel. In an unpaired browser it
goes through the hub in plain form, as artifacts do now, except when the app is "encrypted only" or the
level is "Required for everything".

The machine opens only that port. It always refuses the ports of Codinger. The access ends when you or
the session close it, when the session is archived, or when a different program uses the port.
The first program that a start command puts on the port, while its task runs, counts as the app's own.
Callers who cannot see the session cannot see its app.

### A web address for each app

Each app gets its own host name, for example `app-k3v9x2m4q7.codinger.app`. The browser then
keeps two apps apart from each other, from artifacts and from Codinger. The name is random, and
Codinger does not use it again for another app.

I chose this and not a path such as `/app/3000/`, because on a path:

- all apps share one origin, so one app can read another
- an address such as `/api/items` goes to the wrong place

This needs a wildcard DNS record and a Worker route for `*.codinger.app`. The free Cloudflare
certificate covers one level of names, so the name is `app-….codinger.app` and not `….apps.codinger.app`.
The route also gets the requests for `web.` and `artifacts.`. The same Worker answers those, and I
must test that nothing changes there. Any other host below `codinger.app` needs a route of its own.

### What an app must do

- **Its addresses: nothing.** Absolute paths such as `/api/…` work.
- **Its Host check: nothing.** The machine sends `Host: localhost:3000`.
- **Frames: nothing.** Codinger shows the app in a frame, and some apps forbid frames
  (`frame-ancestors 'none'`). For an app that you approved, Codinger changes that one rule to allow
  only the Codinger page. The app's other security rules stay.
- **Not in the first version:** WebSockets (so no live reload), cookies, and apps with a service worker of
  their own. Links with the full address `http://localhost:3000/…` do not work either.

## 8. Order of the work

| Step | Result | Tests |
|---|---|---|
| 1. Browser test page | Shows if frames, video and PDFs work through a service worker | Chrome and Safari on this Mac |
| 2. Protocol | `shared/` code for the handshake, the pairing code and the messages | Published vectors, a changed message, a repeated message, a wrong key, different codes |
| 3. Tunnel, pairing and the setting | The Codinger page and the machines talk through the tunnel | Each level does what section 5 says; no silent fallback, also with an old version; a removed key stops at once |
| 4. Images, files, artifacts, push and the agent tool | All of the table in section 6 | What passes through the test hub holds no plain content |
| 5. Local apps | A test app on a phone, in plain form and encrypted | One app cannot reach another app, another port or Codinger; an "encrypted only" app never goes in plain form |

- I will test with a hub that runs on this Mac (`wrangler dev`) and with a second Codinger that has no sessions.
- A real iPhone needs HTTPS. So in step 4 I will ask you for a test hub on Cloudflare, apart from yours.
- **A push to `main` deploys your hub, and your machines then update themselves.** So all work stays on
  the branch `hub-e2e` until you say yes. After that update, the setting is off on each machine.

### Results

**Step 1 (2026-12-24): the design works in Chrome 159 and Safari 26.6 on a Mac.** Through a service worker with an
encrypted connection, these work in both: images, video (also when you move to another time), a PDF frame, live
data, a 30 MB file, the page of an agent, and an app in a frame with its own web address.

- A sandboxed frame without `allow-same-origin` does not reach the service worker, as expected. The page must load it first.
- After a hard reload, the page gets its service worker back without a second reload (Chrome only; not tested in Safari).
- Not tested yet: an iPhone, Firefox, a download through the service worker, and a service worker that Safari stopped.

**Step 2 (2026-12-24): the protocol code is in `shared/noise.ts` and `shared/pairing.ts`.** It gives the published
values for both handshakes, in Node, Chrome and Safari. `npm test` runs the tests.

**Step 3 (2026-12-24): the encrypted connection, pairing and the setting work.** The test used the real hub code on this
Mac, two test servers and Chrome. The hub recorded all that it passed on.

- With encryption off, the hub's record holds a marker text from the settings. With encryption, it does not.
- When the hub changes, repeats or drops a message, the connection closes and comes back encrypted.
- An unpaired page cannot read or change the encryption settings, also when it claims to be encrypted.
- One browser pairing reaches the second machine. A removal reaches it too.
- An older Codinger works at "Enabled" with an open lock, and is refused at "Required for everything".
- Not covered until step 4: images, videos, PDFs and other files that the browser loads itself, and artifacts. At
  "Enabled" they still go in plain form, also in a paired browser. At "Required for everything" they do not show.
- On a machine's own page, **Continue without encryption** lasts until its server stops or you click **Try again**.
- Not tested: Safari with the whole page, because Safari refuses the hub's sign-in cookie on plain `http://localhost`.

**Step 4 (2026-12-24): images, files, artifacts, notifications, the marks and the agent tool work.** The same test
hub recorded all that it passed on.

- A paired Chrome shows images, a video, HTML pages, SVG files and an artifact with its data. The hub's record has none of it.
- An artifact's key gets "not found" for Codinger's own API. It stops when you remove the browser.
- An "encrypted only" session or artifact gives an unpaired browser its name only. This covers search, the list of
  old conversations and direct addresses.
- A machine encrypts each notification for one paired browser. For "encrypted only", other browsers get "A session needs you".
- An agent hears of the level with its next message, and not from the text of its system prompt. A change of
  that text would make each session write its cache again.
- "Encrypted only" stays on, and holds, when you turn encryption off.
- Not tested: an iPhone, Safari with the whole page, Firefox, and a real push service.

**Step 5 (2026-12-24): local apps work.** A test app with made-up data shows in Chrome on this Mac, and at the
size of a phone, without a change to the app. It shows in plain form, encrypted, on the machine itself and from
another machine.

- One app cannot read another app or Codinger. Codinger's own ports are refused.
- An "encrypted only" app is refused in plain form. A paired browser's key for one app opens only that app.
- An app closes when you close it, or when a different program uses the port. It stays open when its session is archived.
- On a machine's own page, each app gets a port of its own on `127.0.0.1`, as it has no hub address there.
- All requests to the hub now go through its Worker first, also for the page's own files. Before, Cloudflare
  answered those by itself. An app can have any path, so the Worker must look at the host name first.
- Not tested: the wildcard route on Cloudflare, Windows (how Codinger finds the program on a port), and an iPhone.

## 9. Decisions

Decided on 2026-12-24:

- The setting has two levels, "Enabled" and "Required for everything", so that you do not lose access to
  Codinger. Single pages can require encryption.
- Local apps follow the setting. They do not always need a paired browser.
- The design is good. Step 1 can start.

## 10. The release

1. **The DNS record.** In the zone `codinger.app`, add type `AAAA`, name `*`, content `100::`, proxied. Without it, local
   apps do not open through the hub, and all else works.
2. **The push to `main`.** It deploys the hub with the new route `*.codinger.app/*`. The machines then update themselves.
3. **The check.** `web.`, `artifacts.` and the site `codinger.app` must answer as before.
4. **The iPhone test.** Encryption is off on each machine until you turn it on.

To go back, revert the commit on `main`, or in Cloudflare choose the version before for the Worker.

## Sources

- Noise: https://noiseprotocol.org/noise.html, with vectors in
  https://github.com/haskell-cryptography/cacophony
- X25519 in Safari 18.4: https://webkit.org/blog/16574/webkit-features-in-safari-18-4/
- Frames that a service worker does not see:
  https://github.com/web-platform-tests/wpt/blob/master/service-workers/service-worker/sandboxed-iframe-fetch-event.https.html
- Safari's 7 days: https://webkit.org/tracking-prevention/
- Cloudflare routes: https://developers.cloudflare.com/workers/configuration/routing/routes/
- Cloudflare certificates: https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/
