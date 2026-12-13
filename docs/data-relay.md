# Keeping data for apps: the relay

**Status: proposal, not approved, nothing built.** Until the owner approves it, [delivery](delivery.md) keeps refusing apps that keep data. Approval of this design does not open [cost admission](cost-admission.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The app** | The browser of each user | Runs all of the author's code |
| **The relay** | Cloudflare | Passes messages on. Keeps no data and runs no app code |
| **The store** | One browser of the owner | Keeps the data of every app |

When Ann adds an order:

1. Ann's browser runs the app. The app calls `orders.handle(context)`.
2. The host in her browser sends the request to the relay.
3. The relay adds who sent it and from which app, and passes it to the store.
4. The store checks the item, saves it and answers.
5. The relay passes the answer back to Ann's browser.

If the store is not connected, the relay says so at once and `handle` answers `503`. That is accepted: apps do not keep data while the store is off.

Authors see none of this. Where code runs is decided here, and the contract does not change.

## Cost and quotas

Limits read from the Cloudflare docs on 2026-12-13. Everything used is available on the free plan.

| Resource | Free plan | Included in Workers Paid | Our ceiling per day |
| --- | --- | --- | --- |
| Durable Object requests | 100,000 a day | 1 million a month | **16,100** |
| Durable Object duration | 13,000 GB-s a day | 400,000 GB-s a month | **6,450 GB-s** |
| Worker requests | 100,000 a day | 10 million a month | **50,000** |
| Static asset requests | free, unlimited | free, unlimited | none |

The ceiling is 50% of the strictest of the two plans, with 31 days in a month. The account is on Workers Paid, which bills what goes over instead of stopping, so its monthly amounts count too.

What is counted:

- Opening a connection is one Worker request and one Durable Object request.
- Twenty messages to the relay count as one Durable Object request. Messages from the relay are free.
- One action is two messages to the relay, the request and the answer: **0.1 request**.
- A relay that only waits is not charged, as long as it can hibernate.

Estimate for 10 users with 500 actions each per day, and a new connection every 10 actions:

| Resource | Per day | Share of our ceiling |
| --- | --- | --- |
| Durable Object requests | 500 for messages, 500 for connections, about 75 for the store's heartbeat | 7% |
| Durable Object duration | about 15 GB-s, assuming 10 ms per message | under 1% |
| Worker requests | 500 | 1% |
| Rows written and data stored | none | 0% |

At the same rate of connections, the ceiling is about 80,000 actions a day.

This is an estimate, not a limit. A faulty app could send messages without end. The relay closes a connection that sends too many, and browsers wait longer after each failed attempt, but neither is a strict account-wide limit. Cost admission stays closed until there is one, and has to cover Durable Object requests and duration as well.

### Alternatives

For the same 5,000 actions a day:

| Alternative | Durable Object requests | Why not |
| --- | --- | --- |
| The app runs in a Worker, the store stays in a browser | about 5,300 (33%) | Five times the usage, and app code gets only 10 ms of CPU. Its advantage: see decision 1. |
| The data is kept in a Durable Object, without a store | about 5,000 (31%), plus rows written | Five times the usage, and at most 5 GB. Its advantages: the data is always available, and backups need no browser. |

## How it works

### The app in the user's browser

- Each app keeps its own Worker and its own host name, so apps cannot read each other's pages or storage.
- The files of the app and of the host become static assets. They are served behind Access, without running the Worker.
- A service worker runs the host and the app. It answers every request below the app's path by calling `App.handle`. The first visit loads a small page of ours that installs it.
- The build refuses Node built-ins, which browsers do not have, and picks the browser version of dependencies.
- The host connects when the app first uses data, and again when needed after the browser stopped the service worker.
- If no answer comes within 10 seconds, `handle` answers `503`. The item may have been saved anyway. The host does not try again, because that could add an item twice. The timer is in the browser, so that the relay can hibernate.

### The relay

- One Durable Object for all apps, in a Worker of its own, `cf-infra-relay`. It uses the WebSocket Hibernation API, no timers and no storage.
- It trusts only what our own Workers tell it when a connection opens: the user, the app, and the `fields` of its data. It remembers them with the connection, which allows 16,384 bytes. The build refuses an app whose `fields` do not fit.
- It never takes the user or the app from a message.
- It refuses messages over 1 MiB from users and over 16 MiB from the store, half of what Cloudflare accepts.
- It closes a connection that is older than one hour at its next message. The browser then connects again, which makes Access check the user again.

### The store

- A page of ours on `cf-infra-relay`. It runs no app code.
- It keeps items in the browser's database (IndexedDB), under the app name and the interface name. It checks items against `fields`, adds `id`, and takes `user` from the relay.
- It handles one request at a time, so that every copy of an app sees the same data.
- Only one store is connected at a time. The relay refuses a second one.
- A browser without data does not connect by itself. It first asks the owner to start a new store or restore a backup. Otherwise opening the page on another computer would make all data look lost.

### Access

Two things differ from what delivery does today:

- **Access per host name instead of per Worker.** Access on a Worker refuses every WebSocket with `403`. The Cloudflare docs say to protect the host name instead, which also works for `workers.dev`. Protection then covers only that host name, so previews must stay off and the Worker must get no other address.
- **The Worker verifies the Access token itself.** `ctx.access`, which the host uses now, is not available in a Worker with static assets. The token is in the `Cf-Access-Jwt-Assertion` header. The Worker must check its signature, audience and expiry.

Browsers let any website open a WebSocket to any address, so the Worker also refuses connections whose `Origin` is not the app's own host.

## Risks of keeping data in one browser

- **Losing the data.** Clearing the browser's data or losing the computer loses everything that is not in a backup. The page asks the browser for persistent storage, which only prevents automatic clean-up.
- **The browser pausing the page.** Browsers can freeze or close background tabs to save memory, and an open connection does not reliably prevent it. The store needs a window that stays open, on a computer that does not sleep.
- **One computer, one connection.** While it is off, no app can read or save data.

## Decisions for the owner

1. **Can a user get around an app's own rules?** Yes, if the app runs in their browser. Someone with technical skills can skip a rule such as "only Ann may delete orders", although the contract tells authors that an app can refuse a request. They cannot pretend to be someone else or reach an app that they may not open. *Recommended: accept it, because only people whom the owner approved can sign in. Otherwise the app has to run in a Worker, at five times the usage.*
2. **Who may open the store?** Whoever opens it can read the data of every app. *Recommended: only the owner, with an Access policy of its own. The owner supplies the email address when running Setup Access policy.*
3. **How is the data backed up?** *Recommended: the store writes a backup to a file that the owner chose, at most once a minute and only after changes, for example in a folder that is synchronised elsewhere. This needs Chrome or Edge.*
4. **Do apps without data also run in the browser?** *Recommended: yes. One way to run apps is simpler, and opening an app then costs no Worker request.*

## To find out first

The documentation that was read does not settle these, and the design depends on them:

- whether an open WebSocket keeps a service worker running, and for how long. If not, there are more connections than estimated;
- whether the browsers that must be supported can run service workers made of ES modules;
- whether the store's heartbeat, answered by Cloudflare without waking the relay, counts as a message. The estimate assumes that it does;
- what a service worker's answer cannot do, such as setting cookies.

## Order of work after approval

1. Answer the open questions above.
2. Build the app host for browsers and the Access changes, for apps without data.
3. Build the relay and the store, with backup and restore.
4. Let delivery accept apps that keep data, and update [delivery.md](delivery.md).

All of it can be built and tested without uploading anything.

## Sources

- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- https://developers.cloudflare.com/network/websockets/
- https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- https://developer.chrome.com/docs/web-platform/page-lifecycle-api
