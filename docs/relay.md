# The relay, and the messages between apps

**Status: approved by the owner on 2026-12-13, built, and online. Programs can send [over HTTP](#sending-over-http) since 2026-12-14.** The approvals are exceptions in [AGENTS.md](../AGENTS.md#approved-exceptions), and what they cover is [below](#decisions-of-the-owner). The channel `drive`, which the relay answers itself, is in [drive.md](drive.md).

## The idea

When an app on Ann's computer sends a message to the channel `notes`:

1. The app calls `produce`, with the text or bytes that it wants to send. The launcher on that computer sends them to the relay.
2. The relay adds who is signed in there, and passes the message to every computer where an app is subscribed to `notes`.
3. The launcher there gives it to that app, with Ann's identity. The app decides for itself whether to act, and answers.
4. The answer goes back the same way, and is what `produce` returns.

If nobody is subscribed, the relay says so at once and `produce` returns `undefined`. Nobody keeps the message. What it is for, and what is in it, is between the authors of the apps.

## How it works

```
a launcher ◄──WebSocket──► cf-infra (checks the sign-in) ◄──► cf-infra-relay
```

- **One address**, `apps.gunesis.net`, for the page and every launcher. Its Access application covers everything there except the [addresses of the channels](#sending-over-http), which have their own.
- **All connections are alike.** Every computer has one WebSocket, shared by all its apps. Messages and answers go over it in both directions. There are no roles, and no code for one kind of computer only.
- **The relay only needs to know which channels are subscribed on which computer.** A message goes to each of those, and an answer to the connection that sent the message.
- **Two Workers** replace one Worker per app, which would be empty now that apps run on users' computers:
  - `cf-infra` has the static files, checks who signed in, and passes on [what programs send over HTTP](#sending-over-http). It is the only one with addresses.
  - `cf-infra-relay` has only the Durable Object. `cf-infra` reaches it through a binding, which adds no Worker requests. It is separate because `cf-infra` is deployed again for every new app version, and deploying the Worker of a Durable Object can restart it and close all connections.
- **In the launcher**, `src/launcher/relay-connection.ts` is the one class with the one WebSocket. `src/launcher/subscribers.ts` has the apps here that are subscribed, and gives them the messages that come in.
- **Not server-sent events (SSE).** They only go from Cloudflare to the device, so every action would need a request of its own. A Worker cannot pass that on through the connection of another request, so each action would be a whole Durable Object request instead of a twentieth per message: about 34% of our ceiling instead of 4%, and at most about 15,000 actions a day.
- The Durable Object (`src/relay/`) uses the WebSocket Hibernation API and no timers. What it has to remember about a connection is kept with the connection, so it can be removed from memory at any moment. Cloudflare keeps that until the connection closes, and does not say where. Its storage, which is permanent, has two things: the [count of the day](#the-limit-of-the-day) while no connection is open, and the [manifest of Drive](drive.md#one-manifest).
- The launcher connects when an app first sends something, and closes the connection after 10 minutes without use. While an app here is [subscribed](#when-an-app-is-subscribed), it stays open, because a message can come at any moment. Otherwise nothing comes that was not asked for, and an open connection with a message every minute would use about 0.7% of our daily limit for each computer.
- **Who sent a message** is the user who is signed in where the sending app runs. The relay takes that from what our Worker verified, never from the message. So an app that gets a message cannot send on as whoever sent that one. The name of the sending app comes from the launcher there, and a changed launcher could name another one, so it is information and not proof.
- It refuses messages over 16 MiB, half of what Cloudflare accepts. The launcher refuses messages and answers over 15 MiB, because the rest comes on top. The relay has 128 MB of memory, and it was not tried whether a message of that size to a group on many computers fits in it.
- It closes a connection older than one hour at its next message, so that Access checks the user again. The launcher connects again after 50 minutes, when nobody waits for an answer. Apps that are subscribed there get no messages for that moment.
- Limits: 2,000 messages per connection, without answers, 20 connections per user, and 2,000 messages an hour for all apps of one launcher.
- **Not for websites.** Any website can open a WebSocket with the cookies of a user who is signed in. Browsers then say which site it is, in the `Origin` header, and the Worker refuses every connection that has one. The launcher sends none.
- A launcher that has to stay connected finds out with a message every minute whether its connection still works. The relay answers that itself. Cloudflare could do it without waking the relay, but then the count would miss those messages. It then connects again at once. If that fails, it tries again with the next message, and less often while it keeps failing, up to every five minutes or so.

## Messages and channels

Apps publish messages to channels and subscribe to them. The contract says what a channel is. An author chooses its name and its kind, and the same name is the same channel for every app:

| | Group | Hub |
| --- | --- | --- |
| Subscribers | Any number | One, for everyone. A second one is refused |
| A message goes to | Every subscriber | That one |
| The answer | The first one. Later ones are dropped | The one of that subscriber |

- **A channel has rules for delivery, and nothing else.** It is not tied to a computer or a user, and cf-infra does not filter: everyone who is subscribed gets the message, and decides whether to act. It knows nothing about what an app does with it.
- **A name is a group or a hub.** As long as someone is subscribed to it as one kind, the other kind is refused.
- The relay decides this, for apps on one computer as well, because only it sees all of them (`src/relay/relay.ts`). It also gives the message to the computer that sent it, if an app is subscribed there.
- **An answer is whatever the app returned**, also with an error status. An app that stops or throws an error gives none. The relay says how many computers got the message, so the sender knows at once when all of them failed.
- If more than one app on a computer is in a group, the launcher gives the message to all of them, and passes on the first answer.

## When an app is subscribed

1. An app on a channel is in the list like any other, on every computer. The launcher knows its channel from that list.
2. When a user opens the app, its process starts, and from then on the launcher tells the relay every minute that it is subscribed.
3. It ends when the launcher stops, the app disappears from the list, or a new version is on another channel. If the app crashes or gets a new version, the next message starts it.

**Nobody takes a channel from an app that is subscribed.** Everyone can open every app, which must not change who gets the messages of a hub. An app that is refused still shows its own pages, and `launcher.log` says why it gets no messages. It tries again only when its process starts again, so that two computers do not take turns. The relay takes another one when the first is gone, or silent for two and a half minutes.

**Nobody takes over by itself either.** If the app of a hub is gone, another one that was refused does not continue in its place, because it has other folders. Nobody is subscribed until a user opens one. The contract leaves this to cf-infra.

**Everyone who can sign in is trusted with this.** Anyone on the sign-in list who opens an app on a channel gets the messages of everyone there, and for a hub, the first one who opens it. The list of people is the only protection, and who should run what is for them to agree on.

## The address of the relay

Access must protect the **host name** instead of the Worker, because Access on a Worker refuses every WebSocket with `403`. It then covers only that host name, so previews and the `workers.dev` address must stay off, and the Worker must get no other address. The **Setup Cloudflare** workflow creates the Access application before any Worker exists, and turns on WebSockets, which were off for `gunesis.net`. `cf-infra-relay` gets no address at all.

## Sending over HTTP

Only apps can send to a [channel](#messages-and-channels), through the WebSocket of the launcher on their computer. A program elsewhere on the internet has no launcher, but nearly every program can send an HTTP request.

This is the only way for programs, also for those on the same computer as the app. There were keys for those, which used nothing of Cloudflare and needed no channel. The owner had them removed on 2026-12-14, to have one way in and no keys to copy or lose.

### From a request to a message

Every channel gets an address: `https://apps.gunesis.net/channels/<name>`. The body of a request to it becomes a message on that channel, and the answer to the message is the answer to the request.

```
any program ──HTTPS──► Access ──► cf-infra ──WebSocket──► cf-infra-relay ◄──WebSocket──► a launcher ──► the app
```

1. A program sends a request to the address of a channel.
2. Without a token, Access answers `401` and says where to sign in. That is standard OAuth. The user signs in with Google in a browser, and the program gets a token.
3. The program sends the request again, with the token. Our Worker checks who signed in, opens a WebSocket to the relay, and sends the body as a message to the channel.
4. The relay passes it on as it does now, with the identity of that user, and an app that is subscribed answers.
5. The Worker returns that answer to the program, and closes the WebSocket.

**The relay gets no second way in.** To the relay, the Worker is one more connection that sends a message. Delivery, identity, hubs and groups stay as they are, and so does how apps receive messages.

**It is for HTTP, and not for a certain program or protocol.** The Worker never looks at the body. What it means is between the program and the author of the app.

### Requests and answers

| Request | Becomes |
| --- | --- |
| `POST`, with `application/json` or `text/*` | A message with text |
| `POST`, with any other type, or none | A message with bytes |
| Other methods | `405`, and no message |
| With an `Origin` header | `403`. Browsers send it, and another website could use the cookies of the user |
| More than 1 MiB | `413` |
| To the channel `drive` | `403`. Only the launcher sends there |

| What happened | Answer |
| --- | --- |
| An app answered | Its status, its body and its `content-type`. No other header, so an app cannot set cookies for our address |
| Nobody is subscribed | `503`, at once |
| Every subscriber failed | `502` |
| No answer within 10 seconds, as for every message | `504`. The app may have handled it |
| The limit of the day is reached | `429` |

- Our own errors are JSON: `{ "error": "…" }`.
- **Only the body goes along.** A message has no method, query or headers, so the app does not get those of the request. What it has to know must be in the body.
- An answer comes whole, not in parts.

### Who can use it

- **The same people as now:** those on the sign-in list, with Google. There are no keys and no anonymous access.
- **A program acts as the user who signed in.** The app gets that identity and decides what is allowed, as always. The program then holds the sign-in for up to two weeks. Access checks the list again every 15 minutes.
- **The program must support OAuth**, with a browser for the user to sign in. One that runs without any user cannot use this.
- **Every channel has an address.** cf-infra does not know which are meant for this, and has no setting for it. Apps already have to check what they get.
- **The program is not an app**, so there is no `senderApp`.

#### An Access application of its own

A token works for a whole Access application. With the present one, the token of such a program would also open the list of apps, the registry and `/relay`, where it could subscribe to a channel and get the messages of others.

So `apps.gunesis.net/channels/*` gets a second application, with the same policy and provider:

- Access uses the more specific application for a path.
- The Worker accepts the token of the second one only for `/channels/`, and that of the first one only for everything else.
- After the sign-in, Access sends the user back to an address of the program. The second application has a list of those addresses, and refuses others. Each program on the internet needs its address there. The list comes from the repository secret `ACCESS_RETURN_ADDRESSES`, as the people come from `ACCESS_USER_EMAILS`, and **Setup Cloudflare** copies it. Without that secret, it is empty. Programs on the user's own computer use a loopback address, such as `http://127.0.0.1:<port>`, which is always allowed. `http://localhost:<port>` is not.

It is free: two of 50 applications. No new public host name is needed.

### Where it is

| Where | What |
| --- | --- |
| `src/worker/channel-entrance.ts` | Makes a message of a request, and a response of the answer |
| `src/worker/page-worker.ts` | Checks the token, for the application that the path belongs to |
| `src/worker/relay-connector.ts` | Connects to the relay, for launchers and for requests, and says which share of the day they may use |
| `src/relay/first-answer.ts` | Waits for the first answer, for the launcher and the Worker |
| `src/relay/relay.ts` | Takes 20 connections per user, because every request has one while it waits. When there are more, those without a subscribed app are closed first |
| `scripts/access.ts`, `scripts/setup-cloudflare.ts`, `src/page-platform.ts` | The second Access application. Delivery publishes nothing until it exists |

`scripts/cost-admission.ts` stays the same: the Workers are uploaded with the calls that it allows already.

**In the contract**, no interface changes. Since 0.9.2 it says that the root can pass on messages from other programs, and that `Context.senderApp` is then undefined, as it is for an ordinary request ([cf-infra-app#23](https://github.com/gunesis-game/cf-infra-app/issues/23)). `consume` tells the two apart. An app can't tell which program sent a message, only which user.

**In apps:** nothing. An app that is on a channel gets these messages like any other.

### Alternatives

| Option | Why not |
| --- | --- |
| Give the program a launcher | Not possible for a program that runs on computers of someone else |
| A tunnel to each computer | Makes the computer reachable instead of the channel, and needs another program there |
| A request to the relay instead of a WebSocket | Costs about the same, keeps the relay awake while it waits, and is a second way in |
| A host name of its own | Works too, but needs another address, and the static files would be there as well |
| Service tokens | They belong to nobody, and the contract needs a user |

### Its limits

- The app has to run on a computer that is on. Otherwise the answer is `503`.
- Ten seconds, and no answers in parts. A longer limit would be a separate decision, for all messages.
- A protocol that needs something from the headers works only if the body has it too.
- How to take back the sign-in of one program is not documented. Removing the person from the list always works.

### Example: an AI assistant that uses MCP

This is only an example of a program and a protocol. Nothing in the design is made for it.

Ann wants Claude on the web to use an app on the channel `notes`. MCP is a protocol in which such assistants send JSON over HTTP.

1. `https://claude.ai/api/mcp/auth_callback`, where Claude takes users back to after a sign-in, is added to the secret `ACCESS_RETURN_ADDRESSES`, and **Setup Cloudflare** is run.
2. Ann adds `https://apps.gunesis.net/channels/notes` to Claude as a connector, and signs in with Google.
3. Claude sends its MCP requests there. The app gets each as text, with Ann's identity, and answers with JSON.

MCP also has headers, which the app does not get. The body has the same values, so the app can work without them. It cannot compare the two, which MCP asks of a server.

## Cost and quotas

Limits read from the Cloudflare docs on 2026-12-13.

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
- A message to a hub is two messages to the relay, with the answer: **0.1 request**. In a group, every computer that is subscribed answers, so it is one more for each of them.
- A relay that only waits is not charged, as long as it can hibernate.

Estimate for 10 users who each send 500 messages to a hub per day, with 10 connections per user and one computer that is subscribed:

| Resource | Per day | Share of our ceiling |
| --- | --- | --- |
| Durable Object requests | 500 for messages, 100 for connections, about 75 for the message every minute | 4% |
| Durable Object duration | about 25 GB-s, with the 17 ms per message that was [measured](#measured) | under 1% |
| Worker requests | about 100 for connections, and a few per user for signing in | under 1% |
| Rows written, for the count | about 260 if every connection is the only one, of 50,000 | under 1% |
| Storage | one number and a date | under 1% |

With the same number of connections, the limit is about 140,000 messages a day to a hub, or about 50,000 to a group on five computers. Each computer that is subscribed the whole day uses another 0.5% of our ceiling.

### The cost over HTTP

Limits read from the Cloudflare docs on 2026-12-14. Nothing new is added: the same two Workers and the same Durable Object.

One request to a hub is one Worker request, and 1.1 Durable Object requests: one for the connection, and a tenth for the message and the answer. That is **11 times as much as a message from an app**, because each HTTP request needs a connection of its own. A Worker cannot share one between requests.

| Resource | Our ceiling per day | 100 HTTP requests a day | 2,000 HTTP requests a day |
| --- | --- | --- | --- |
| Durable Object requests | 16,100 | 110, under 1% | 2,200, 14% |
| Worker requests | 50,000 | 100, under 1% | 2,000, 4% |
| Durable Object duration | 6,450 GB-s | about 2 GB-s, under 1% | about 40 GB-s, under 1% |

100 is one person who tries it. 2,000 is ten people with 200 each.

- **Waiting is free.** The relay can hibernate while an app works on its answer. If the Worker sent the relay a normal request instead, that would keep it awake, at up to 1.25 GB-s each time.
- **The limit of the day still holds**, because the relay counts these connections and messages like all others.
- **Programs may not use up the day of the apps.** A program can send without end. So once half of the limit of the day is used, by anyone, the relay accepts nothing more from this entrance, and apps go on. With nothing else in use, that is about 6,500 HTTP requests.
- **Calls to the storage:** none as long as any computer is connected. If none is, nobody can answer, and such a request reads the count once and saves it twice.
- Worker requests still have no strict limit, as for the page. Only people on the list get past Access.

### The limit of the day

The relay counts every connection and every message, and stops at 90% of our ceiling, which is 14,490 requests a day (`src/relay/daily-count.ts`). It then closes every connection, because a message on an open one is charged even if nobody reads it, and refuses new ones until midnight in UTC, when Cloudflare's day starts too. Until then, no message goes to another app, `produce` throws an error, and everything else works.

- The last 10% is for attempts to connect while the relay is closed. The page's Worker then asks the relay only every ten minutes, and the launchers try less and less often, up to every five minutes.
- **Messages cause no calls to the storage.** Each connection carries its part of the count. One that closes leaves its part to another that is open, and only the last one leaves it in the storage, where the next one finds it. So the storage is read once and saved twice each time that the only connection is renewed, about 60 saves a day for one computer that is always connected. At the limit of the day, it cannot be more than about 29,000.
- **The count can be too low after a sudden restart**, for example when a new version of the relay is uploaded. What the open connections counted since the first of them opened is then lost.
- If the storage does not work, the relay refuses the first connection, so nobody can use it.
- The duration needs no count of its own. There is one relay, so even without a pause it cannot use more than about 11,000 GB-s a day, which is less than both plans include. With the messages that the limit allows, at 17 ms each, it is about 630 GB-s.

What it does not cover: **Worker requests**. Someone on the sign-in list who tries on purpose can still send those without end, as they already can to the page. Only a person can stop that, by removing them from the list. The count also only knows this relay, and no other Durable Object in the account, of which there are none.

Long before that limit, the launcher and the relay both limit how many a connection sends, so that one faulty app does not use up the day for everyone. Cloudflare's own [spending limit](https://developers.cloudflare.com/durable-objects/platform/spend-management/) would not be enough: it starts after the included usage, takes effect late, and does not stop messages on connections that are open already.

### Measured

On 2026-12-13, with the real Cloudflare and one waiting computer, which sends one message a minute. From Cloudflare's analytics, for three periods of five minutes:

| Resource | Per five minutes | That is per day | Limit of the free plan |
| --- | --- | --- | --- |
| Time that the relay was active | 0.08 s | 24 s | none |
| Duration | 0.011 GB-s | 3.1 GB-s | 13,000 GB-s |
| Messages to the relay | 5 | 1,440, charged as 72 requests | 100,000 requests |
| Rows written | 5 | 1,440 | 100,000 |

So the relay does hibernate between messages. Nothing was measured yet with an app that sends messages, or with more than one computer. The rows were those of an earlier version, which saved the count with almost every message. It also changed what it remembers about the connection each time, and that was not counted as rows. The version that only saves when connections open and close was measured on 2026-12-14, with [requests over HTTP](#tried-over-http-with-the-real-cloudflare) while no computer was connected: one read and two saves for each connection. The second save happens only if the part of the closed connection can still be read, so it can, as in the tests.

Nothing else costs money: Node.js comes from nodejs.org, and neither the script nor the launcher is signed.

### Tried over HTTP with the real Cloudflare

On 2026-12-14, right after the first upload, the owner added `https://apps.gunesis.net/channels/notes` to Claude on the web and signed in with Google. Nobody was subscribed to that channel. Claude said that the account was authorized, and that connecting failed. From Cloudflare's analytics:

- **The sign-in works.** Without a token, the address answers `401` and points to a description of the sign-in for exactly that address.
- **Requests from a data centre get through.** All 22 requests with a sign-in that are in the statistics by path got our `503`, as they should without a subscriber.
- **One attempt to connect was about 24 requests**, because that program tries again after a `503`. So about four such attempts use up the 100 requests a day of the test.

| For 24 requests | Used | Each |
| --- | --- | --- |
| Worker requests | 24 | 1 |
| Events in the relay | 72 | 3: the connection, the message and the end of the connection |
| Duration | 0.46 GB-s | 0.02 GB-s |
| Rows read and written | 24 and 48 | 1 and 2, because no computer was connected |

The analytics count every event in full. Cloudflare charges a request for a connection and one for 20 messages, and does not mention the end of a connection. So this agrees with the 1.1 requests [above](#the-cost-over-http). Even if all three were charged in full, 100 requests a day would be 300, under 2% of our ceiling.

**An app answered.** Later that day, an app was open on a computer of the owner, and the same program sent to its channel. Both requests got `200`, and the program showed that it was connected. Before the app was open, the same address answered `503`.

**A sign-in for a channel opens nothing else.** The owner signed in to a temporary script the same day, which then used its token as a program could. `/channels/notes` let it through, with `503`. `/identity`, `/`, `/npm/` and `/relay` all refused it with `401`. The script also asked to renew the token for the page instead of the channel. Access did give out a token then, but the same four addresses refused that one too.

**A program used an app.** The same day, Claude used an app through its channel, with three calls in all, and each got the right answer.

## Risks

- **Every app on a channel sees the messages of everyone there**, and it is written by an author. Anyone who can publish a package of the organisation can publish one for any channel, and [anyone who can sign in can open it](#when-an-app-is-subscribed).
- **An app only gets messages while it runs.** While the computer with a hub is off or asleep, or nobody opened the app there, nobody gets the messages, and they are not kept. What an app kept in its folders is on that one computer, and up to its author.

## Decisions of the owner

On 2026-12-13:

- **cf-infra does not keep data.** It provides the infrastructure, such as the relay, which carries messages and answers. That changed on 2026-12-30 for the names of files, in the [manifest of Drive](drive.md#one-manifest).
- **The relay may keep the count of the day**, so that its use has a strict limit. Nothing else, until the manifest.

On 2026-12-14:

- **An app is subscribed only while a user runs it.** Its channel is the one thing about it that may be known before that. No setting or key chooses the app or the computer, see [when an app is subscribed](#when-an-app-is-subscribed).
- **Apps exchange only messages**, over channels that authors name. There is no request for data: what a message carries can be anything. Nobody is subscribed to a channel as a certain user or computer, the identity only goes along, and the first answer wins.
- **A message is always sent as the user where the sending app runs**, never as whoever sent the message that the app got.

On 2026-12-14, for HTTP:

- **The use:** up to 100 HTTP requests a day for the test, which is about 110 Durable Object requests and 100 Worker requests, at $0. The accepted risk is the same as for the page: Worker requests have no strict limit.
- **A program acts as the user who signed in to it**, and can send to every channel as that user.
- **This entrance closes at half of the limit of the day**, so that apps can go on.

## What was done

- Build the relay, and connect launchers to it. Done on 2026-12-13, in code and tests: two launchers on one computer reach each other through our Worker and relay, with Cloudflare imitated.
- Deliver the relay. Approved by the owner on 2026-12-13, to test it with the real Cloudflare, and online since the same day. One computer stayed connected then, to [measure](#measured) that the relay hibernates.
- Let programs on the same computer use an app with a key. Done on 2026-12-14, and removed the same day, when the owner decided that programs only [send to a channel](#sending-over-http).
- Move to contract 0.9.1: [messages and channels](#messages-and-channels) instead of requests for data. Done on 2026-12-14, in code and tests. Online since the same day.
- Let programs [send to a channel over HTTP](#sending-over-http). Approved and done on 2026-12-14, and online since the same day. [Tried](#tried-over-http-with-the-real-cloudflare) with a real program, which got answers from an app.

**Still to do:** try a hub and an app that sends to it with the real relay, also from a second computer.

## Sources

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
- https://developers.cloudflare.com/workers/observability/errors/
- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/
- https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/
- For the example: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http and https://claude.com/docs/connectors/building/authentication
