# The Drive channel

**Status: the design was chosen, and its exception approved, by the owner on 2026-12-17. The Google OAuth client and the repository secrets exist. Google was tested the same day ([below](#tested-with-google)). Built and uploaded the same day, and Drive was connected for real ([below](#tested-with-google)).**

The code: `src/relay/drive-channel.ts` (everything of Google), `src/relay/relay.ts` (gives it the messages on `drive`), `src/worker/relay-connector.ts` (passes the sealed copy on), `src/launcher/drive-consent.ts` and `src/launcher/local-server.ts` (the consent after the sign-in), and `src/relay-platform.ts` (the secrets). The tests are `test/drive-channel.test.ts` and `test/launcher/drive.test.ts`.

## The problem

Apps want to save files in the Google Drive of the user. Everyone who signs in already has a Google account, because the sign-in list only takes Google. But Cloudflare Access cannot give an app access to Drive:

- The Google provider of Access only asks Google for the name and the email address, and has no setting for more. We may not change or replace it anyway.
- Access never passes on the tokens of Google. It keeps the email address and gives out its own token.

An app that asks Google itself would keep a Google token that works without Cloudflare. If somebody is taken off the sign-in list, that token would still work. **Drive must never work without the sign-in of Cloudflare.**

## The idea

The user agrees to Drive right after the launcher's sign-in, in the same browser tab, once. After that, Drive is a channel, `drive`, that the relay answers itself, as the user of the connection.

```
the app ──► launcher ──WebSocket──► cf-infra-relay (Durable Object) ──HTTPS──► Google
                          ▲
       opened with the Access token and the sealed copy of the Google token
```

- **Everything of Drive is in the relay.** Only `cf-infra-relay` has the Google client secret and the key for sealing. There is no new path on `apps.gunesis.net`.
- **The Google token never leaves Cloudflare.** The launcher keeps a sealed copy: the token, encrypted with the relay's key. Without the relay, the copy is of no use, also not to Google.
- **Apps never see it.** The relay uses the copy of the connection.
- **Not for apps yet.** The state below is in the form of Google Drive requests, so an app that sent it would stop working if cf-infra moved away from Google. Apps get the user's files only through the contract, which has been asked for in [cf-infra-app#25](https://github.com/gunesis-game/cf-infra-app/issues/25). Then the launcher implements that, and the state of `drive` becomes the launcher's own business.

## Where it runs

The relay is one Durable Object for everyone: the Worker `cf-infra` always asks for the one named `relay`. The Worker checks the Access token, passes the WebSocket on to it, and is not involved after that. Messages go straight between the launcher and the Durable Object, which uses Cloudflare's hibernation for WebSockets, so it sleeps while nothing comes.

The calls to Google are made in the Durable Object, while it handles a message on `drive`. That is the only place that knows the user of each connection.

## The sign-in, with Drive

The steps of [the launcher's sign-in](data-relay.md) stay as they are. Google answers the launcher the same way Access does: on `127.0.0.1`.

1. The launcher signs in with Access as now: the user signs in with Google, Access checks the list and asks whether the launcher may act for the user, and the launcher swaps the one-time code for its tokens.
2. The launcher opens its connection to the relay, as now.
3. **New:** if the launcher has no sealed copy that works, it sends `start` to `drive`, with a random value. The relay answers with an address at Google, with the email address of the connection as `login_hint`, the narrow permission `drive.file` (files that the apps make, or that the user opens with them), `openid email` so that Google says whose account it is, and `http://127.0.0.1:4100/drive-connected` as the return address. 4100 is the launcher's port, the same for everyone (`settings.json`).
4. The launcher sends the browser tab of the sign-in on to that address. The user agrees at Google, and Google sends the browser back to the launcher with a one-time code and the random value.
5. The launcher checks the random value, and sends `connect` to `drive`, with the code.
6. The relay exchanges the code with the client secret, and checks that Google says the email address is verified and the same as that of the connection. Otherwise it keeps nothing.
7. The relay seals the token of Google with the user, keeps it with this connection, and answers with the sealed copy. The launcher keeps it in its own folder, next to the sign-in, and shows the apps.

The code is of no use to anyone who catches it, because the exchange needs the client secret, which never leaves the relay. If the user says no at Google, the tab goes on to the apps, and `drive` answers `401` until the user connects Drive with the link on the launcher's page (`/drive`). The launcher keeps the copy in `drive.json`, with the user it is for.

An app could send `start` and `connect` too. That does no harm: the token is always for the user of the connection, and only for the Google account with the same email address.

## Connecting to the relay

The launcher sends the sealed copy with its Access token when it opens the WebSocket. The Worker `cf-infra` passes it on to the relay with the identity, without opening it. The relay keeps it with the connection, as it keeps the identity, and in no storage. When it opens the copy, it checks that it is of the user of the connection.

## Sending to Drive

The state of a message to `drive` is one JSON line, a newline, and then bytes, if there are any:

```
{"method":"POST","path":"/upload/drive/v3/files","query":{"uploadType":"resumable"},"type":"application/json"}
<the body>
```

- `method` is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`, and `path` starts with `/drive/v3/` or `/upload/drive/v3/`, without a query.
- `query`, `type` (the `content-type`), `range` (for a part of a download) and `contentRange` (for a part of an upload) are optional texts.

`start` and `connect` are the same line with `{"start":{"state":"…"}}` or `{"connect":{"code":"…"}}`, and no bytes. `start` answers `{"address":"…"}`, and `connect` the sealed copy.

The relay opens the copy of the connection, refreshes the token of Google when it has to, sends the request to `https://www.googleapis.com`, and answers with the status, the body, and of the headers only `content-type`, `location`, `range` and `content-range` of Google: what an upload in parts needs. Only `www.googleapis.com` and Google's token address are used, and only paths of the Drive API. The relay's own answers have a JSON body with `error`.

| What happened | Answer |
| --- | --- |
| Google answered | Its status, those headers and body |
| Not a request of the Drive API | `400` |
| Google answered with more than 4 MiB | `502`. Ask for a part with `range` |
| The connection has no copy, or Google no longer accepts it | `401`. The user connects Drive again on the launcher's page |
| The copy is of another user than the connection | `403` |
| More than 4 MiB | `413`. Bigger files go in parts, with an upload of Google that can be continued |
| No answer of Google within 8 seconds | `504`. The launcher waits 10 seconds for every answer (`src/launcher/relay-connection.ts`) |

Nobody can subscribe to `drive`: the relay refuses that, as it refuses a second hub. The limits of every connection stay: 2,000 messages, and one hour (`src/relay/relay.ts`). That is 8 GB in parts of 4 MiB.

## When somebody is taken off the list

- The launcher gets no new Access token within 15 minutes, because Access checks the list again at each renewal. Without it, there is no new connection, and no Drive.
- A connection that is open stays open until the relay closes it, after one hour at most. That is as for all messages now.
- The sealed copy on the computer is of no use without a connection that Access opened, and Google does not accept it.
- The user can also take the permission back in their Google account.

## What it costs

From the docs of Cloudflare on 2026-12-17: a received WebSocket message is billed as one twentieth of a request, and the relay counts it that way. It closes at 90% of its limit, about 290,000 messages a day (`src/relay/main.ts`). Waiting for I/O keeps a Durable Object in memory, and that time is billed.

- **Requests:** a part of a file is one message, and connecting Drive is two. A few hundred a day is well below 1% of what the relay allows.
- **Duration:** a few seconds for each part stays far inside the 400,000 GB-s that the plan includes each month.
- **Memory:** the relay is one Durable Object for everyone, and the examples of Cloudflare bill 128 MB. That is why a part may be 4 MiB, not the 16 MiB of other messages.
- **Worker requests:** none more. The sealed copy goes along with the connection that the launcher opens anyway.
- **Google:** the Drive API has no charge.

## Google's rules

From the docs of Google on 2026-12-17:

- `drive.file` is a non-sensitive scope. It needs no security assessment, only Google's basic verification of the app.
- While the app is in testing, at most 100 test users can use it, and their permission ends 7 days after they agree. Every user then connects Drive again.
- Whether an app with only non-sensitive scopes can be published without that basic verification was not clear from the docs.

## Tested with Google

Google's docs list the client secret as optional at its token address, and say that desktop clients cannot keep one. If Google accepted a code without the secret, whoever has the code could get a token without Cloudflare. So the owner tested the real web application client by hand on 2026-12-17:

| Step | Google's answer |
|---|---|
| Consent, returning to `http://127.0.0.1:4100/drive-connected` | Accepted, with the random value back unchanged |
| Exchange of the code without the secret | 400 `invalid_request`, "client_secret is missing." |
| Exchange of the code with the secret | 200, scope `drive.file` only |
| Refresh without the secret | 400 `invalid_request`, "client_secret is missing." |
| Refresh with the secret | 200 |

The permission was then taken back at Google, and the test was deleted. So only who has the secret, which is the relay, can turn a code into a token, or renew it.

After the upload on 2026-12-17, the owner signed in with the launcher on Windows, and its page said "Google Drive is connected". So Google accepted the return address on `127.0.0.1:4100` and the scopes `openid email` next to `drive.file`, the relay exchanged the code with the secret, and the email address of the Google account was the one that signed in.

- **The first time**, Google asked the owner to sign in before it showed the consent. Google does that when the browser has no session of its own at Google, for example when the launcher signed in to Access with a renewal token and the browser never went to Google. After that, the browser has the session, and Google asks no more.
- **"Connect it again"** goes straight to the consent, every time. That is on purpose: the relay asks with `prompt=consent`, because Google only gives a renewal token when the user agrees, and the relay needs one each time.

## The exception

Approved by the owner on 2026-12-17, as exception 4 in [AGENTS.md](../AGENTS.md).

1. **What would use quota:** messages and duration of the Durable Object in `cf-infra-relay`, which then calls Google; three secrets in `cf-infra-relay`; one more header that `cf-infra` passes to the relay.
2. **Expected use for a test:** under 300 parts a day, against the relay's limit of about 290,000 messages. More regular use needs a new look at the real numbers.
3. **Zero-cost options, and why they do not work:** an app that asks Google itself keeps a token that works without Cloudflare. Access cannot ask for Drive and does not pass on Google's tokens. Domain-wide delegation needs Google Workspace.

It would change exception 2, which says that the relay has no address and keeps only the count of the day. The relay still has no address, and keeps nothing else in its storage: the sealed copy is kept with the connection, like the identity. The secrets go up with the upload of the relay that is already allowed, so `scripts/cost-admission.ts` allows no new call.

## What this changes in the rules

The owner decided on 2026-12-17 that the relay itself answers the channel `drive`. It is the only exception to these rules in [AGENTS.md](../AGENTS.md):

- The relay looks at the state of a message, only on `drive`. That is needed because the state is the only thing that says which call to make. The sealed copy is not in it.
- The relay is the subscriber of a channel, only of `drive`.
- A channel is defined by what is done with it, only `drive`.

## Secrets and setup

- A human creates a Google OAuth client of the type web application in Google Cloud, with `http://127.0.0.1:4100/drive-connected` as its only return address (4100 is the launcher's port, from `deliver.ts`), and turns on the Drive API. It is separate from the client of the Access Google provider, so that work on Drive cannot break the sign-in.
- While it is in testing, the email addresses of the sign-in list are its test users.
- The client ID, the client secret and the key for sealing are the repository secrets `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and `DRIVE_SEAL_KEY`. **Deliver** sends them as secret bindings in the upload of `cf-infra-relay`. They are never printed. Its return address goes with it as the plain variable `DRIVE_RETURN`, made from the port in `deliver.ts`.
