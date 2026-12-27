# The Drive channel

**Status: the design was chosen, and its exception approved, by the owner on 2026-12-17. The Google OAuth client and the repository secrets exist. Google was tested the same day ([below](#tested-with-google)). Built and uploaded the same day, and Drive was connected for real ([below](#tested-with-google)). The same day, the owner decided that apps get the files of the user only through the contract, `UserFiles` of contract 0.10.0, and the channel became the launcher's own. That is built, and not uploaded yet.**

The code: `src/relay/drive-channel.ts` (the consent and Google's token), `src/relay/drive-files.ts` (the files in Drive), `src/relay/drive-seal.ts` (what the relay seals), `src/relay/relay.ts` (gives it the messages on `drive`), `src/worker/relay-connector.ts` (passes the sealed copy on), `src/launcher/drive-consent.ts` and `src/launcher/local-server.ts` (the consent after the sign-in), `src/launcher/user-files-connection.ts` and `src/launcher/app/relayed-user-files.ts` (`UserFiles` for the apps), and `src/relay-platform.ts` (the secrets). The tests are `test/drive-channel.test.ts` and `test/launcher/drive.test.ts`.

## The problem

Apps want to keep files that follow the user to every computer, and the contract gives them `UserFiles` for that. cf-infra keeps those files in the Google Drive of the user. Everyone who signs in already has a Google account, because the sign-in list only takes Google. But Cloudflare Access cannot give an app access to Drive:

- The Google provider of Access only asks Google for the name and the email address, and has no setting for more. We may not change or replace it anyway.
- Access never passes on the tokens of Google. It keeps the email address and gives out its own token.

An app that asks Google itself would keep a Google token that works without Cloudflare. If somebody is taken off the sign-in list, that token would still work. **Drive must never work without the sign-in of Cloudflare.**

## The idea

The user agrees to Drive after the launcher's sign-in, in the same browser tab, once. After that, Drive is a channel, `drive`, that the relay answers itself, as the user of the connection.

```
the app ──► launcher ──WebSocket──► cf-infra-relay (Durable Object) ──HTTPS──► Google
                          ▲
       opened with the Access token and the sealed copy of the Google token
```

- **Everything of Drive is in the relay.** Only `cf-infra-relay` has the Google client secret and the key for sealing. There is no new path on `apps.gunesis.net`.
- **The Google token never leaves Cloudflare.** The launcher keeps a sealed copy: the token, encrypted with the relay's key. Without the relay, the copy is of no use, also not to Google.
- **Apps never see it, nor Google.** An app only has the contract's `UserFiles`: read, write, list and remove text files by name. The launcher implements it with messages on `drive`, which only it sends. If cf-infra kept the files somewhere else, no app would notice ([AGENTS.md](../AGENTS.md)).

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

**At every launch**, also when the launcher restarted itself after an update, the first page that it shows once it has the apps sends one `list` to `drive`, for files that no app has. If the answer is `401`, what the user agreed to has ended, and the tab goes on to Google. After a sign-in, the tab also waits for the apps before it goes there: until then the launcher can still update and restart itself, and the new one would refuse what the user brings back from Google. This happens every 7 days while the Google client is in testing ([below](#googles-rules)). If the user does not answer there, the next launch asks again. If they say no, the launcher removes its copy and does not ask again. If the relay or Google cannot be asked, the page shows the apps. After that it does not check, so the page can still say that Drive is connected until the next launch.

Apps cannot send to `drive`: the launcher refuses it. A program that sends to the address of the channel acts as the user who signed in to it, has no sealed copy, and only ever gets a token for that same user and Google account.

## Connecting to the relay

The launcher sends the sealed copy with its Access token when it opens the WebSocket. The Worker `cf-infra` passes it on to the relay with the identity, without opening it. The relay keeps it with the connection, as it keeps the identity, and in no storage. When it opens the copy, it checks that it is of the user of the connection.

## The files of the user

An app declares `export interface Journal extends UserFiles {}` and gets an object for it, as the contract says. Its process checks the contract's rules for names and text, and so does the launcher, which stops an app that sends something else. The launcher then sends the use to `drive`, with the package of the app and the name of the interface, which together say whose files they are. The file is for the user who is signed in on the computer, never for the sender of a message.

The state is one JSON line, a newline, and then the bytes of a part of the file, if there are any:

| Line | Answer |
| --- | --- |
| `{"list":{"app":"…","files":"Journal"}}` | `200`, `{"names":[…]}` |
| `{"read":{"app":"…","files":"Journal","name":"…"}}` | `200` with the first part, or `404` if there is no such file |
| `{"read":{"next":"…"}}` | `200` with the next part |
| `{"write":{"app":"…","files":"Journal","name":"…","size":N}}` and the first part | `200` when it was the last, otherwise `202` |
| `{"write":{"next":"…"}}` and the next part | the same |
| `{"remove":{"app":"…","files":"Journal","name":"…"}}` | `200`, also if there was no such file |
| `{"start":{"state":"…"}}` | `200`, `{"address":"…"}`, [above](#the-sign-in-with-drive) |
| `{"connect":{"code":"…"}}` | `200` and the sealed copy |

- **Parts.** A part has 4 MiB, the last one less, so a file of 10 MB is three messages. Where it goes on is in the header `x-next`, sealed for the user: the relay only takes it back from the same user. A read also says the whole size in `x-size`.
- **Whole writes.** A write is an upload of Google that can be continued. Google keeps the file as it was until the last part has come.
- **The same version.** A read in parts reads the version of the file that it began with, also when another place writes meanwhile.
- **In Drive**, every file is in the folder `cf-infra`, with the name that the app gave it. Two properties of its own say whose it is: `cfInfraFiles`, a hash of the package and the interface, because Google only keeps short ones, and `cfInfraName`, the name. The folder is made the first time.
- **One folder, also after a race.** Drive cannot look for the folder and make it in one step, so writes of new names at the same time, or a search that does not show a folder made a moment ago, can make several. Every write therefore takes the oldest, by when it was made, and after making one it looks again. A write that sees more than one moves up to ten files of the others into the oldest, and puts another one into the bin once it is empty and ten minutes old, when no search can choose it any more. Before that, a write could still be putting a file into it, and the bin would take that file along. The files keep their properties, so moving them changes nothing for an app. This was seen with the real Drive, when an app wrote eight new files at a time ([#4](https://github.com/gunesis-game/cf-infra/issues/4)), and `test/drive-channel.test.ts` repeats it.
- **Two of a name.** Two places can make the same name at the same time, and Drive then has two files. The one changed last counts, for reading, writing and the list. Remove removes both.
- **Remove** puts the file in the bin of the user's Drive, from which they can take it back for 30 days.

The relay renews the token of Google when it has to, and only calls `www.googleapis.com` and Google's token address. The launcher turns its answers into those of the contract (`src/launcher/user-files-connection.ts`):

| What happened | Relay | The app gets |
| --- | --- | --- |
| The connection has no copy, Google no longer accepts it, or does not allow the file | `401` | `reason: 'not-allowed'` |
| The copy is of another user than the connection | `403` | `reason: 'not-allowed'` |
| The Drive is full (`storageQuotaExceeded`) | `507` | `reason: 'full'` |
| Google answered something else, too late (8 seconds), or the relay cannot be reached | `503`, `504`, `502` | `reason: 'unavailable'` |
| Not something that the launcher sends | `400`, `413` | the launcher never sends it |

Nobody can subscribe to `drive`: the relay refuses that, as it refuses a second hub. The limits of every connection stay: 2,000 messages, and one hour (`src/relay/relay.ts`).

**Not tested with Google yet:** uploads in parts and reading a version with `range` are tested against an imitation of Drive (`test/fake-drive.ts`), written from Google's docs.

**Seen with the real Drive on 2026-12-18:** Drive's search finds a file the moment it is written, which the contract asks. A probe made a file with properties of its own 50 times, and changed it, with the `drive.file` scope and the same kind of search as the relay. Each time, the first search right after found the new file, and the newest version of the changed one. That does not rule out a lag under other load, so `#folder` still copes with one. The probe and its files were removed afterwards.

## When somebody is taken off the list

- The launcher gets no new Access token within 15 minutes, because Access checks the list again at each renewal. Without it, there is no new connection, and no Drive.
- A connection that is open stays open until the relay closes it, after one hour at most. That is as for all messages now.
- The sealed copy on the computer is of no use without a connection that Access opened, and Google does not accept it.
- The user can also take the permission back in their Google account.

## What it costs

From the docs of Cloudflare on 2026-12-17: a received WebSocket message is billed as one twentieth of a request, and the relay counts it that way. It closes at 90% of its limit, about 290,000 messages a day (`src/relay/main.ts`). Waiting for I/O keeps a Durable Object in memory, and that time is billed.

- **Requests:** a part of a file is one message, so a file of 10 MB is three, connecting Drive is two, and a launch is one. A few hundred a day is well below 1% of what the relay allows.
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
- Only the launcher sends to a channel, only to `drive`. Apps get what it does only through the contract.

## Secrets and setup

- A human creates a Google OAuth client of the type web application in Google Cloud, with `http://127.0.0.1:4100/drive-connected` as its only return address (4100 is the launcher's port, from `deliver.ts`), and turns on the Drive API. It is separate from the client of the Access Google provider, so that work on Drive cannot break the sign-in.
- While it is in testing, the email addresses of the sign-in list are its test users.
- The client ID, the client secret and the key for sealing are the repository secrets `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and `DRIVE_SEAL_KEY`. **Deliver** sends them as secret bindings in the upload of `cf-infra-relay`. They are never printed. Its return address goes with it as the plain variable `DRIVE_RETURN`, made from the port in `deliver.ts`.
