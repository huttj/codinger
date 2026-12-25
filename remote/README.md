# Run a hub of your own

The hub gives remote access to your machines: sign-in, your machines' pages through
`<hub>/m/<machine>/`, push notifications, artifacts and published transcripts. It is a
Cloudflare Worker with one Durable Object, and it has one owner. The maintainer's hub runs at
https://web.codinger.app and signs in only the maintainer. To use remote access, deploy a hub
of your own with the steps below.

Your machines connect to the hub. The hub does not connect to your machines, and your
machines open no port.

## What you need

- A Cloudflare account.
- A domain in that account (its DNS on Cloudflare). This guide uses `example.com`.
- Node.js 23.6 or later, and a clone of this repository with `npm install` done.

The hub uses these Cloudflare products:

| Product | What the hub uses it for |
|---|---|
| Workers and static assets | The hub, and the Codinger page it serves |
| Durable Objects (SQLite) | Sign-ins, machines, push subscriptions |
| Email Routing (`send_email`) | The mail with the sign-in code and link |
| R2 | Published transcripts (`/s/<id>`) |

The free tiers are enough for one person. Cloudflare may ask for a payment method before it
turns on R2.

## 1. Choose two host names

The hub needs two host names on your domain, and their names must start with `web.` and
`artifacts.`:

- `web.example.com`: the hub and the Codinger page.
- `artifacts.example.com`: artifact pages. They run on a host of their own, so that their
  scripts never run as the hub's page.

Local apps of your machines open at `app-<id>.example.com`. For these, the config has a route for
`*.example.com/*`, and you make one DNS record yourself: type `AAAA`, name `*`, content `100::`,
proxied. The route gets every host below your domain that has no route of its own. If you use other hosts
there, remove the route from the config: then local apps do not open through the hub.

The hub and the page find one host from the other by that start (`web.` to `artifacts.`), so
other names do not work. You do not make DNS records: `wrangler deploy` makes them.

## 2. Turn on Email Routing

The hub sends the sign-in mail through Email Routing.

1. In the Cloudflare dashboard, open your domain, then **Email** → **Email Routing**.
2. Turn on Email Routing. Let Cloudflare add its DNS records.
3. Under **Destination addresses**, add each address that may sign in.
4. Open the mail that Cloudflare sends to each address, and verify the address.

The hub can send only to verified destination addresses. The sender (`MAIL_FROM`) must be an
address on the domain, for example `login@example.com`. It does not need a mailbox.

## 3. Make the R2 bucket

```sh
cd remote
npx wrangler login
npx wrangler r2 bucket create codinger-shares
```

You can use another bucket name. Then put that name in the config in step 4.

## 4. Write the config

`remote/wrangler.jsonc` is the config of the maintainer's hub. Do not change it and do not
deploy it. Use a copy of the template:

```sh
cp wrangler.example.jsonc wrangler.local.jsonc
```

Git ignores `wrangler.local.jsonc`, so an update of Codinger does not change it. In it, change:

| Key | Value |
|---|---|
| `routes` | Your two host names: `web.example.com` and `artifacts.example.com` |
| `vars.ALLOWED_EMAILS` | The addresses that can sign in, comma-separated |
| `vars.MAIL_FROM` | The sender of the sign-in mail, on your domain |
| `send_email[0].allowed_destination_addresses` | The same addresses as `ALLOWED_EMAILS` |
| `r2_buckets[0].bucket_name` | The bucket from step 3 |

To keep the addresses out of the config, leave `ALLOWED_EMAILS` and `allowed_destination_addresses` out,
and set a secret after the first deploy: `npx wrangler secret put OWNER_EMAILS -c wrangler.local.jsonc`.

The name `codinger-web` is the name of the Worker in your account. You can change it.

## 5. Build and deploy

Run these from the top of the repository:

```sh
npm run build
cd remote
npx wrangler deploy -c wrangler.local.jsonc
```

`npm run build` puts the Codinger page in `dist/`, and the Worker serves it. The first deploy
can take some minutes before the two hosts answer.

Open https://web.example.com (your own host). Sign in with an address from
`ALLOWED_EMAILS`. The mail has a 6-digit code and a link.

## 6. Connect your machines

On each machine, give Codinger the address of your hub. Do one of these:

- In Codinger, open **Settings** → **Remote access**. Put `https://web.example.com` in
  **Address of the hub**. Then click **Connect this machine**.
- Or set `CODINGER_REMOTE_HUB=https://web.example.com` in the environment before Codinger
  starts. The address in Settings, when there is one, comes first.

Codinger opens the approval page on the hub. Check that it shows the same code as Settings,
and approve the machine. Then open https://web.example.com from any browser where you signed
in, or from your phone.

## Push notifications

You do not set up keys. The hub makes its VAPID key pair the first time a browser asks for
it, and keeps it in its Durable Object. To get notifications in a browser, turn them on in
**Settings** → **General** in that browser. On an iPhone, add the page to the Home Screen
first.

## Updates

Codinger on your machines updates itself from GitHub. The hub does not. After an update that
changes `web/`, `shared/` or `remote/`, deploy the hub again (step 5), so that its page and
its Worker match your machines.

The workflow `.github/workflows/deploy-web.yml` deploys the maintainer's hub. It runs only in
the repository `huttj/codinger`, so it does not run in a fork.

## Limits

- One hub has one owner. Each address in `ALLOWED_EMAILS` sees the same machines.
- Artifacts show only on the `web.` host. On the `workers.dev` address of the Worker (when you
  turn on `workers_dev`), the page works, but artifacts do not show.
