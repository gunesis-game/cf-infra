# Sending to a channel over HTTP

**Status: approved by the owner, built and online since 2026-12-14. A program on the internet signed in and got answers from an app the same day.** The approval is one of the exceptions in [AGENTS.md](../AGENTS.md#approved-exceptions), and what it covers is [below](#what-the-owner-decided).

## The problem

Only apps can send to a [channel](data-relay.md#messages-and-channels), through the WebSocket of the launcher on their computer. A program elsewhere on the internet has no launcher, but nearly every program can send an HTTP request.

This is the only way for programs, also for those on the same computer as the app. There were keys for those, which used nothing of Cloudflare and needed no channel. The owner had them removed on 2026-12-14, to have one way in and no keys to copy or lose.

## The idea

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

## Requests and answers

| Request | Becomes |
| --- | --- |
| `POST`, with `application/json` or `text/*` | A message with text |
| `POST`, with any other type, or none | A message with bytes |
| Other methods | `405`, and no message |
| With an `Origin` header | `403`. Browsers send it, and another website could use the cookies of the user |
| More than 1 MiB | `413` |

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

## Who can use it

- **The same people as now:** those on the sign-in list, with Google. There are no keys and no anonymous access.
- **A program acts as the user who signed in.** The app gets that identity and decides what is allowed, as always. The program then holds the sign-in for up to two weeks. Access checks the list again every 15 minutes.
- **The program must support OAuth**, with a browser for the user to sign in. One that runs without any user cannot use this.
- **Every channel has an address.** cf-infra does not know which are meant for this, and has no setting for it. Apps already have to check what they get.
- **The program is not an app**, so there is no `senderApp`.

### An Access application of its own

A token works for a whole Access application. With the present one, the token of such a program would also open the list of apps, the registry and `/relay`, where it could subscribe to a channel and get the messages of others.

So `apps.gunesis.net/channels/*` gets a second application, with the same policy and provider:

- Access uses the more specific application for a path.
- The Worker accepts the token of the second one only for `/channels/`, and that of the first one only for everything else.
- After the sign-in, Access sends the user back to an address of the program. The second application has a list of those addresses, and refuses others. Each program on the internet needs its address there. The list comes from the repository secret `ACCESS_RETURN_ADDRESSES`, as the people come from `ACCESS_USER_EMAILS`, and **Setup Cloudflare** copies it. Without that secret, it is empty. Programs on the user's own computer use a loopback address, such as `http://127.0.0.1:<port>`, which is always allowed. `http://localhost:<port>` is not.

It is free: two of 50 applications. No new public host name is needed.

## Cost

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

## Where it is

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

## Alternatives

| Option | Why not |
| --- | --- |
| Give the program a launcher | Not possible for a program that runs on computers of someone else |
| A tunnel to each computer | Makes the computer reachable instead of the channel, and needs another program there |
| A request to the relay instead of a WebSocket | Costs about the same, keeps the relay awake while it waits, and is a second way in |
| A host name of its own | Works too, but needs another address, and the static files would be there as well |
| Service tokens | They belong to nobody, and the contract needs a user |

## Limits of this design

- The app has to run on a computer that is on. Otherwise the answer is `503`.
- Ten seconds, and no answers in parts. A longer limit would be a separate decision, for all messages.
- A protocol that needs something from the headers works only if the body has it too.
- How to take back the sign-in of one program is not documented. Removing the person from the list always works.

## Tried with the real Cloudflare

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

The analytics count every event in full. Cloudflare charges a request for a connection and one for 20 messages, and does not mention the end of a connection. So this agrees with the 1.1 requests [above](#cost). Even if all three were charged in full, 100 requests a day would be 300, under 2% of our ceiling.

**An app answered.** Later that day, `agent-nav-mcp` 0.3.0 was open on a computer of the owner, and the same program sent to its channel. Both requests got `200`, and the program showed that it was connected, without tools, because the app had none yet. Before the app was open, the same address answered `503`.

**A sign-in for a channel opens nothing else.** The owner signed in to a temporary script the same day, which then used its token as a program could. `/channels/notes` let it through, with `503`. `/identity`, `/`, `/npm/` and `/relay` all refused it with `401`. The script also asked to renew the token for the page instead of the channel. Access did give out a token then, but the same four addresses refused that one too.

**A program used an app.** Version 0.4.0 of `agent-nav-mcp` got two tools the same day. Claude called both through the channel, three calls in all, and each got the right answer.

## What the owner decided

1. **The use:** up to 100 HTTP requests a day for the test, which is about 110 Durable Object requests and 100 Worker requests, at $0. The accepted risk is the same as for the page: Worker requests have no strict limit.
2. **A program acts as the user who signed in to it**, and can send to every channel as that user.
3. **This entrance closes at half of the limit of the day**, so that apps can go on.

## Order of work

1. Create the issue on cf-infra-app. Done on 2026-12-14.
2. Build it, with tests that imitate Access and Cloudflare. Done on 2026-12-14.
3. Set `ACCESS_RETURN_ADDRESSES`, if a program on the internet should be tried. Run **Setup Cloudflare**, and then **Deliver** with `publish`, each with the approval of the owner. Done on 2026-12-14.
4. Try it, and look at the real use. [Done](#tried-with-the-real-cloudflare) on 2026-12-14, without an app that answers.
5. Try it with an app that answers.

## Example: an AI assistant that uses MCP

This is only an example of a program and a protocol. Nothing in the design is made for it.

Ann wants Claude on the web to use an app on the channel `notes`. MCP is a protocol in which such assistants send JSON over HTTP.

1. `https://claude.ai/api/mcp/auth_callback`, where Claude takes users back to after a sign-in, is added to the secret `ACCESS_RETURN_ADDRESSES`, and **Setup Cloudflare** is run.
2. Ann adds `https://apps.gunesis.net/channels/notes` to Claude as a connector, and signs in with Google.
3. Claude sends its MCP requests there. The app gets each as text, with Ann's identity, and answers with JSON.

MCP also has headers, which the app does not get. The body has the same values, so the app can work without them. It cannot compare the two, which MCP asks of a server.

## Sources

- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/
- https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
- https://developers.cloudflare.com/workers/platform/limits/
- For the example: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http and https://claude.com/docs/connectors/building/authentication
