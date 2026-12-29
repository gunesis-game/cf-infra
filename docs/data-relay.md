# Running apps on users' computers, and the messages between them

**Status: approved by the owner on 2026-12-13, built, and online.** The launcher, the bootstrap scripts, the registry, the page, its Worker and the relay are online. On 2026-12-14, an app on a channel answered messages that a program [sent over HTTP](channel-entrance.md#tried-with-the-real-cloudflare). The approval includes the [decisions](#decisions-of-the-owner) below, and [cost admission](cost-admission.md) is open for the page and the relay only. How the page is made and published is in [delivery.md](delivery.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The page** | Cloudflare, static files | Starts the download of the bootstrap script, and holds the list of apps and the [registry](delivery.md#the-registry) |
| **The launcher** | The computer of each user | Our program. Signs the user in, downloads the apps and runs them in Node.js |
| **The relay** | Cloudflare | Passes [messages](#messages-and-channels) between the apps on all computers, and the answers back. Keeps no messages and runs no app code |

When an app on Ann's computer sends a message to the channel `notes`:

1. The app calls `produce`, with the text or bytes that it wants to send. The launcher on that computer sends them to the relay.
2. The relay adds who is signed in there, and passes the message to every computer where an app is subscribed to `notes`.
3. The launcher there gives it to that app, with Ann's identity. The app decides for itself whether to act, and answers.
4. The answer goes back the same way, and is what `produce` returns.

If nobody is subscribed, the relay says so at once and `produce` returns `undefined`. Nobody keeps the message. What it is for, and what is in it, is between the authors of the apps.

cf-infra says who Ann is, and never what she may do, see [who owns what](delivery.md#who-owns-what).

Authors of apps see none of this. Where code runs is decided here. The contract never says where an app runs.

## Why not in the browser

No browser runs Node.js itself, only imitations or parts of it:

| Option | Why not |
| --- | --- |
| WebContainers | Commercial production use needs a paid licence. Firefox and Safari support is alpha or beta. |
| Vivari | Free, but first published in July 2026. Runs Node's own library code on the browser's engine, not Node 26. |
| Nodepod | Imitates Node's modules. |
| A service worker of ours | Has no Node built-ins, so it would have to refuse apps that comply with the contract. |

## Installing and starting

One script does both: `bootstrap.ps1` for Windows, `bootstrap.sh` for Linux.

1. Ann opens `https://apps.gunesis.net` and signs in with Google.
2. The page (`src/page/`) starts the download of the script for her system at once, and once per tab. It also shows the line to run it, and a link for when the download does not start or the system was guessed wrong.
3. Ann runs the script. It needs no administrator rights.

   ```powershell
   powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\bootstrap.ps1"
   ```

   ```sh
   sh ~/Downloads/bootstrap.sh
   ```

4. The script does only what is still needed:

   | Step | Skipped when |
   | --- | --- |
   | Download pnpm from its release page into a folder of our own, and check it against the hash in the script | our folder has it |
   | Let pnpm install Node.js and the launcher, which is inside the script | our folder has a launcher. It updates itself, so it is never older than the one in the script |
   | Start the launcher | it is already running |

5. The launcher runs in the background. It opens a page of its own in Ann's browser, at `127.0.0.1`, which goes to the sign-in unless the launcher still has a valid token. Access then asks once whether the launcher may act for her, and she clicks **Allow**. The same tab goes on to Google, where she agrees that the apps may use their files in her Drive ([the channel `drive`](drive-channel.md)). If she says no, the apps work without it, and the page has a link to connect it later. The launcher then lets pnpm install the apps, and the page lists them. The page also has buttons to look for updates and to stop.

Ann keeps the script, and runs it again whenever she wants to start the apps. An old copy keeps working, because the launcher lets pnpm install new versions of itself, Node.js and the apps.

- **The page and the scripts are static files behind Access.** Ann's browser is signed in already, so the download needs nothing extra, and it costs no Worker request.
- **No token in the script.** It is the same file for everyone, and anyone who got a copy would still have to sign in.
- **Unfinished installs:** the file `current` names the project to run. It is written when pnpm is done, so an interrupted install is tried again.
- **An existing Node.js or pnpm** on the computer is neither used nor changed. Everything that ours downloads is in our folder.
- **Windows does not run scripts by default**, also not with **Run with PowerShell** in the File Explorer. `-ExecutionPolicy Bypass` allows this one script and changes no setting. A company can forbid it with a group policy.
- **Smart App Control**, if it is on, stops a downloaded `.ps1` file that is opened from the File Explorer, until the user removes the mark that Windows puts on downloads.
- **Removing everything:** the same script with `-Remove` on Windows or `--remove` on Linux.

### The Node.js version

- The contract sets the major version, in `engines` of the contract package.
- This repository pins the exact release, in `deliver.ts`. It must be an LTS release.
- It is a dependency of the project that pnpm installs, with the hash for each system in the lockfile.
- If the launcher finds another Node.js, or a new launcher, before any app runs, it restarts itself at once. Otherwise its page says that a new version is ready, with a button to restart, and the next start uses it too. Node 26 had five security releases between June and December 2026, so a pinned version must not be left to age.

## Signing in

Access has **Managed OAuth** for programs that are not browsers. The launcher uses its standard authorization code flow, with the answer sent to `127.0.0.1`.

- The access token lasts 15 minutes and is renewed without asking. Access checks the policy again each time, so someone who is removed from the list is signed out within 15 minutes.
- The user signs in again after two weeks.
- The token tells the launcher nothing about the user. Our Worker reads the signed `Cf-Access-Jwt-Assertion` header that Access adds, checks its signature, audience and expiry, and tells the launcher the user ID and email, as `{ user, email }` at `/identity`. The launcher asks that once for every access token, so at most about four times an hour, and only while apps are used.
- The launcher keeps the renewal token in a file that only this user of the computer can read. Apps never get it.

## How apps get to the computer

Our workflow publishes a registry and a project, and pnpm installs that:

1. The workflow takes the packages from GitHub Packages, checks them, and makes the [registry](delivery.md#the-registry).
2. It puts everything that a computer needs in one project, and that project in the list of apps, `/apps.json`:

```json
{
  "project": {
    "package.json": "{ \"dependencies\": { \"node\": \"runtime:26.15.0\", \"@gunesis-game/cf-infra-launcher\": \"…\", \"@gunesis-game/lobby\": \"1.4.0\" } }",
    "pnpm-workspace.yaml": "…",
    "pnpm-lock.yaml": "…"
  },
  "apps": [
    {
      "name": "lobby",
      "package": "@gunesis-game/lobby",
      "version": "1.4.0",
      "entry": "src/lobby.ts",
      "pathUrl": "http://lobby.localhost:4100/lobby/",
      "wiring": {
        "takes": ["Mount", "Incoming", "News", "Data"],
        "channel": { "kind": "hub", "name": "notes" },
        "producers": [{ "name": "News", "channel": "news" }],
        "consumer": "Incoming",
        "folders": ["Data"]
      }
    }
  ]
}
```

`wiring` comes from the function of that name in the contract package: what the constructor takes, the [channel](#messages-and-channels) that the app is on, if any, the channels that it sends to, the interface that gives it what was sent, and its folders.

3. The launcher requests the list when it starts, and once a day while it runs. It saves the files of the project in a folder of its own, `projects/<hash>`, and runs `pnpm install --frozen-lockfile` there (`src/launcher/installer.ts`). Then the apps run from that folder. If pnpm fails, what ran before goes on. Old projects are removed at the next start.

- Users never contact GitHub Packages. It needs a GitHub token even for public packages, and would give users packages that nobody checked.
- pnpm gets the token of the launcher for our registry in an environment variable. It is never in a file, and no scripts of packages run.
- pnpm checks every download against the lockfile. That does not protect against someone who can change the page, because the lockfile is there too.
- Node.js does not run TypeScript below `node_modules`. `src/launcher/typescript.mjs` does that, for the launcher and the apps.

## Running an app

- Each app runs in a process of its own, which starts with the first request and starts again if the app stops it. The launcher has the local web server and the token, and only passes requests and answers to the app.
- **Address:** `http://<app>.localhost:<port>` followed by the declared path. The port is the same on every computer, because the contract says that `Mount` is decided at delivery and is the same for every instance. The port is also what makes sure that only one launcher runs: a second one cannot get it, asks the first to open the apps, and stops. If another program uses the port, the launcher says so and stops.
- The server listens on this computer only, at `127.0.0.1` and `::1`. Browsers can try the second one first, so nobody else may have it. It refuses requests with another `Host`, and requests without a secret cookie that the launcher gives the user's browser. Otherwise other websites, and other users of the same computer, could use the apps as Ann. The app does not see the cookie. Every app has a cookie of its own, which ends when the launcher stops. Browsers also say which site makes a request, and the launcher refuses those that another site makes, so one app cannot use another.
- **Programs that are not browsers** cannot use that address. They send to the channel of an app [over HTTP](channel-entrance.md), also from the same computer. An app without a channel is only for browsers.
- A request of more than 16 MiB gets `413`. An answer can have any size, and goes to the browser while the app makes it.
- **Every app runs through the same code.** `src/launcher/app-runner.ts` has the processes, and `src/launcher/app/app-starter.ts` gives the constructor what it takes. Nothing there depends on which app it is.
- **At most one process of an app runs on a computer.** A new version starts after the earlier one has ended. Requests wait for that.
- **Before a planned stop**, the launcher calls the contract's `beforeStop` if the instance has one: when a new version replaces it, when the app is gone from the list, when it started [a program that its author did not name](#the-programs-of-an-app), and when the launcher stops or restarts itself (`src/launcher/app-process.ts`). From then on the app gets no new requests or messages, and the ones that it is handling may finish. Its stop context has the user signed in on this computer, and the files of the user, `produce` and `consume` accept it until `beforeStop` settles. The launcher ends the process once that and the requests are done, or after the **grace period of 20 seconds**, whichever is first, and logs it when the time was up. A crash, a forced stop, or a stop while nobody is signed in skips `beforeStop`. The grace period is decided at delivery (`deliver.ts`) and is the same for every app.
- **Node's permission model** limits each app to reading what is installed, which includes the code of the other apps, and using the [folders that it asked for](#the-folders-of-an-app). Other files and the network are refused, and so are other programs, except for an app that [asks for them](#the-programs-of-an-app). Node's documentation says that this stops mistakes, not malicious code.
- If somebody is subscribed but no answer comes within 10 seconds, `produce` throws an error. The message may have been handled anyway. The launcher does not try again, because that could do something twice.
- Log messages go to a file per app on the user's computer, of at most 5 MiB, and one older file. The owner does not see them.

## The relay

```
a launcher ◄──WebSocket──► cf-infra (checks the sign-in) ◄──► cf-infra-relay
```

- **One address**, `apps.gunesis.net`, for the page and every launcher. Its Access application covers everything there except the [addresses of the channels](channel-entrance.md), which have their own.
- **All connections are alike.** Every computer has one WebSocket, shared by all its apps. Messages and answers go over it in both directions. There are no roles, and no code for one kind of computer only.
- **The relay only needs to know which channels are subscribed on which computer.** A message goes to each of those, and an answer to the connection that sent the message.
- **Two Workers** replace one Worker per app, which would be empty now that apps run on users' computers:
  - `cf-infra` has the static files, checks who signed in, and passes on [what programs send over HTTP](channel-entrance.md). It is the only one with addresses.
  - `cf-infra-relay` has only the Durable Object. `cf-infra` reaches it through a binding, which adds no Worker requests. It is separate because `cf-infra` is deployed again for every new app version, and deploying the Worker of a Durable Object can restart it and close all connections.
- **In the launcher**, `src/launcher/relay-connection.ts` is the one class with the one WebSocket. `src/launcher/subscribers.ts` has the apps here that are subscribed, and gives them the messages that come in.
- **Not server-sent events (SSE).** They only go from Cloudflare to the device, so every action would need a request of its own. A Worker cannot pass that on through the connection of another request, so each action would be a whole Durable Object request instead of a twentieth per message: about 34% of our ceiling instead of 4%, and at most about 15,000 actions a day.
- The Durable Object (`src/relay/`) uses the WebSocket Hibernation API and no timers. What it has to remember about a connection is kept with the connection, so it can be removed from memory at any moment. Cloudflare keeps that until the connection closes, and does not say where. Its storage, which is permanent, has one thing: the [count of the day](#the-limit-of-the-day) while no connection is open.
- The launcher connects when an app first sends something, and closes the connection after 10 minutes without use. While an app here is [subscribed](#when-an-app-is-subscribed), it stays open, because a message can come at any moment. Otherwise nothing comes that was not asked for, and an open connection with a message every minute would use about 0.7% of our daily limit for each computer.
- **Who sent a message** is the user who is signed in where the sending app runs. The relay takes that from what our Worker verified, never from the message. So an app that gets a message cannot send on as whoever sent that one. The name of the sending app comes from the launcher there, and a changed launcher could name another one, so it is information and not proof.
- It refuses messages over 16 MiB, half of what Cloudflare accepts. The launcher refuses messages and answers over 15 MiB, because the rest comes on top. The relay has 128 MB of memory, and it was not tried whether a message of that size to a group on many computers fits in it.
- It closes a connection older than one hour at its next message, so that Access checks the user again. The launcher connects again after 50 minutes, when nobody waits for an answer. Apps that are subscribed there get no messages for that moment.
- Limits: 2,000 messages per connection, without answers, 20 connections per user, and 2,000 messages an hour for all apps of one launcher.
- **Not for websites.** Any website can open a WebSocket with the cookies of a user who is signed in. Browsers then say which site it is, in the `Origin` header, and the Worker refuses every connection that has one. The launcher sends none.
- A launcher that has to stay connected finds out with a message every minute whether its connection still works. The relay answers that itself. Cloudflare could do it without waking the relay, but then the count would miss those messages. It then connects again at once. If that fails, it tries again with the next message, and less often while it keeps failing, up to every five minutes or so.

### Messages and channels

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

### When an app is subscribed

1. An app on a channel is in the list like any other, on every computer. The launcher knows its channel from that list.
2. When a user opens the app, its process starts, and from then on the launcher tells the relay every minute that it is subscribed.
3. It ends when the launcher stops, the app disappears from the list, or a new version is on another channel. If the app crashes or gets a new version, the next message starts it.

**Nobody takes a channel from an app that is subscribed.** Everyone can open every app, which must not change who gets the messages of a hub. An app that is refused still shows its own pages, and `launcher.log` says why it gets no messages. It tries again only when its process starts again, so that two computers do not take turns. The relay takes another one when the first is gone, or silent for two and a half minutes.

**Nobody takes over by itself either.** If the app of a hub is gone, another one that was refused does not continue in its place, because it has other folders. Nobody is subscribed until a user opens one. The contract leaves this to cf-infra.

**Everyone who can sign in is trusted with this.** Anyone on the sign-in list who opens an app on a channel gets the messages of everyone there, and for a hub, the first one who opens it. The list of people is the only protection, and who should run what is for them to agree on.

### The address of the relay

Access must protect the **host name** instead of the Worker, because Access on a Worker refuses every WebSocket with `403`. It then covers only that host name, so previews and the `workers.dev` address must stay off, and the Worker must get no other address. The **Setup Cloudflare** workflow creates the Access application before any Worker exists, and turns on WebSockets, which were off for `gunesis.net`. `cf-infra-relay` gets no address at all.

## The folders of an app

An app that wants to keep something asks for a folder. The author declares an interface for each, and its name is the name of the folder. That is all the permission that is needed: cf-infra has no rules, options or checks of its own for them.

The contract asks for a path of each folder that exists, is the same one after a restart and for every later version, and that no other app can reach. So the launcher (`src/launcher/app-folders.ts`) gives the app `folders/<app>/<name>` in its own folder, and lets that app read and write there. It never looks at what is in it, and never moves or deletes it, also not when the app or the launcher is removed. The one exception is a file that the app itself [offers or fetches](file-share.md).

Everything else is up to the app: what it writes and reads there, and whether and how it makes copies or brings them back. On another computer the same app has other folders, which can be empty.

If cf-infra is ever replaced, the next platform installs the same packages and gives them the same folders. Neither the apps nor what they kept change.

## The programs of an app

An app that has to run other programs, such as a compiler, names them with the contract's `ChildProcesses` ([cf-infra#6](https://github.com/gunesis-game/cf-infra/issues/6)). It starts and ends them itself. The programs are in packages that it depends on, or in its own folders. The user is not asked about the list. All other apps can start none.

- **Node.js cannot limit an app to certain programs.** Its permission is one yes or no, so the launcher gives it only to an app that asks, and watches what starts.
- **A job object of Windows holds the app and everything that starts below it.** For each process of such an app, a small process of its own (`src/launcher/watch/`) calls Windows with `node:ffi`. That is experimental, and a wrong call ends the process that makes it, so it is not in the launcher. The code of the app is only loaded once it is watched. If that fails, the app does not run.
- **Windows leaves programs from the Microsoft Store out of the job**, such as Notepad in Windows 11, and no setting of the job that was tried changes that ([cf-infra#7](https://github.com/gunesis-game/cf-infra/issues/7)). So the watcher also looks for processes that the app or one of its programs started, wherever they are. It looks about every 15 ms while the app or its programs do something, and otherwise every second. It holds each parent open, so that its ID cannot belong to another process, and compares when both started. That way it never ends a program that the user started, also not one of the same kind.
- **A program that is not on the list is ended at once**, whoever started it. Full paths are compared, with links resolved. Then the app stops as planned, its log says which program it was, and it starts again with the next request or message.
- **`conhost.exe` in the `System32` folder of Windows may always run**, because Windows starts it by itself for programs with a console. It does not make an app busy.
- **An app is busy while one of its programs runs**, and for one second after the last one, because a build can start one after another. A new version, or the removal of the app, waits for that without a limit. Until then the earlier version gets the requests and messages, and the launcher's page says that something waits. Only the newest version that waits is started.
- **The user is asked before a stop or restart of the launcher ends such work**, on the page and in the terminal, also when the script removes everything. If they go on, or if there is no input to ask with, the apps get the normal grace period.
- **Nothing is left behind.** Whatever still runs when the app has ended is ended too, and logged. When the launcher itself ends suddenly, Windows ends the app and its programs.
- **Only on Windows.** On Linux such an app does not run, and says so when it is opened. All other apps do.

**Measured** on 2026-12-29 with Node.js 26.15.0: an app started 400 programs that it named, and 160 others, of which 60 at once. All 400 ran. All 160 were ended before they wrote anything. That is no guarantee, because Windows reports a program after it was made.

**Measured with Store programs** on 2026-12-30, with Node.js 26.15.0 and Windows 11 (build 26300): 150 starts of `winget` and 4 of Notepad, directly and through a named program, up to 8 at once. All were ended before they wrote anything. The five that were timed were ended within 70 ms. In the same test, 600 programs that were named all ran. The watcher used 0.8% of one processor core while the app did nothing, and about 30 to 60% while the app started programs without a pause.

**What it does not protect against:** the list limits which programs run, and not what they do. They are not held to the permissions of the app, so they can use every file of the user and the network. A program can also ask Windows to start another one, for example with WMI, through Explorer, or with an address such as `ms-settings:`. A part of Windows is then the parent, so that one is not expected to be seen. That was not tried. A program that ends before its path can be read is only logged. A Store program that ends within about 15 ms may not be seen at all, and what it started is not seen then either.

**For authors:** a package of the organisation can have at most 12.5 MiB, install scripts do not run, and everybody who uses the apps downloads the programs of all of them.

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

So the relay does hibernate between messages. Nothing was measured yet with an app that sends messages, or with more than one computer. The rows were those of an earlier version, which saved the count with almost every message. It also changed what it remembers about the connection each time, and that was not counted as rows. The version that only saves when connections open and close was measured on 2026-12-14, with [requests over HTTP](channel-entrance.md#tried-with-the-real-cloudflare) while no computer was connected: one read and two saves for each connection. The second save happens only if the part of the closed connection can still be read, so it can, as in the tests.

Nothing else costs money: Node.js comes from nodejs.org, and neither the script nor the launcher is signed.

## Risks

- **Authors are trusted more than before.** Their code runs on users' computers, where a malicious app that gets around Node's permissions can do what the user can. The contract's `check` does not look for malicious code.
- **Every app on a channel sees the messages of everyone there**, and it is written by an author. Anyone who can publish a package of the organisation can publish one for any channel, and [anyone who can sign in can open it](#when-an-app-is-subscribed).
- **An app only gets messages while it runs.** While the computer with a hub is off or asleep, or nobody opened the app there, nobody gets the messages, and they are not kept. What an app kept in its folders is on that one computer, and up to its author.
- **Users have to install something**, with a script that Windows does not trust by itself.
- **Support.** Firewalls, antivirus programs and company rules can stop the launcher on a computer that we cannot see.

- **The programs of an app are not limited in what they do**, see [above](#the-programs-of-an-app). An app that asks for them has to be reviewed before it is published. Its list shows what to look at.

## Decisions of the owner

Made on 2026-12-13:

1. **Apps run in Node.js on each user's computer**, downloaded from our own page. Phones and tablets are not supported.
2. **Authorization belongs to each app.** cf-infra only authenticates, and gives every app the identity. Each decides for itself what that user may do: one before it sends a message, and another one when it gets it. Neither has to know the rules of the other. An app runs on the computer of its user, so someone with technical skills can skip a rule in an app, and that is accepted. Nobody can pretend to be someone else, because the user comes from the sign-in.
3. **An app may only read its own folder.** No other files, no other programs and no network, so an app cannot send data elsewhere. Apps that call other websites do not work. That can be allowed later. An app may also use the folders that it asked for. Decision 9 changed this for programs.
4. **cf-infra does not keep data.** It provides the infrastructure, such as the relay, which carries messages and answers.
5. **The relay may keep the count of the day**, and nothing else, so that its use has a strict limit.

Made on 2026-12-14:

6. **An app is subscribed only while a user runs it.** Its channel is the one thing about it that may be known before that. No setting or key chooses the app or the computer, see [when an app is subscribed](#when-an-app-is-subscribed).
7. **Apps exchange only messages**, over channels that authors name. There is no request for data: what a message carries can be anything. Nobody is subscribed to a channel as a certain user or computer, the identity only goes along, and the first answer wins.
8. **A message is always sent as the user where the sending app runs**, never as whoever sent the message that the app got.

Made on 2026-12-29:

9. **An app may start other programs if it names them** in the contract. The launcher ends anything else and stops the app, does not end an app while its programs work, and asks before the user stops it then. The person at the computer is not asked about the list. See [the programs of an app](#the-programs-of-an-app).

## To find out first

The documentation that was read does not settle these, and the design depends on them:

- whether Managed OAuth is free. Other sources call it a beta; the Cloudflare documentation names no plan;
- whether the line that runs the script works with Smart App Control on;
- whether Firefox opens `<app>.localhost` addresses without extra setup. Chromium does: tried on 2026-12-13 with the launcher.

Settled on 2026-12-13 with the real relay: Managed OAuth does accept its token when a WebSocket opens.

Tried on 2026-12-13 with Node 24 on Windows, and removed again: an app in a process of its own, with permissions on and without the token, answered requests from a local server. Reading the user's files, writing files and starting a program were refused. Network access was not refused, because Node only does that since version 25. Node's built-in WebSocket client sent an `Authorization` header.

## Order of work

1. Run **Setup Cloudflare**, see [README.md](../README.md#setup). Done on 2026-12-13.
2. Answer the questions above.
3. Build the launcher (`src/launcher/`), the bootstrap scripts (`src/bootstrap/`) and the build for Node.js, for apps without data. Done on 2026-12-13, and tested on Windows and Linux with a page that imitates Access.
4. Make the page, with the Worker that answers `/identity`, let delivery publish to it, and remove the Worker per app. Done on 2026-12-13, and uploaded the same day. Checked from outside: every path needs a sign-in, the Worker has no other address, and Access registers the launcher and sends it to the sign-in. The owner then tried it on Windows with Chrome: an account that is not on the list was refused, the script installed and started the launcher, and after **Allow** the launcher showed who was signed in. After **Deny** it said so, and a second try worked.
5. Build the relay, and connect launchers to it. Done on 2026-12-13, in code and tests: two launchers on one computer reach each other through our Worker and relay, with Cloudflare imitated.
6. Deliver the relay. Approved by the owner on 2026-12-13, to test it with the real Cloudflare, and online since the same day. One computer stayed connected then, to [measure](#measured) that the relay hibernates.
7. Let delivery accept every app that complies. Approved by the owner and done on 2026-12-13.
8. Let programs on the same computer use an app with a key. Done on 2026-12-14, and removed the same day, when the owner decided that programs only [send to a channel](channel-entrance.md).
9. Move to contract 0.9.1: [messages and channels](#messages-and-channels) instead of requests for data. Done on 2026-12-14, in code and tests. Online since the same day.
10. Let programs [send to a channel over HTTP](channel-entrance.md). Approved and done on 2026-12-14, and online since the same day. [Tried](channel-entrance.md#tried-with-the-real-cloudflare) with a real program, which got answers from an app.
11. Try a hub and an app that sends to it with the real relay, also from a second computer.
12. Move to contract 0.11.0, and call `beforeStop` [before a planned stop](#running-an-app) ([cf-infra#3](https://github.com/gunesis-game/cf-infra/issues/3)). Done on 2026-12-18, and online since 2026-12-29 at the latest.
13. Move to contract 0.12.0, and let apps [give each other files](file-share.md), on the same computer or straight between two ([cf-infra#5](https://github.com/gunesis-game/cf-infra/issues/5)). Done on 2026-12-29, and online since the same day. Between two computers, it is not tried with real ones.
14. Move to contract 0.13.0, and let apps [start the programs that they name](#the-programs-of-an-app) ([cf-infra#6](https://github.com/gunesis-game/cf-infra/issues/6)). Done on 2026-12-29, and online since the same day. Not tried yet with a real app that starts programs.
15. End programs from the Microsoft Store that an app did not name too ([cf-infra#7](https://github.com/gunesis-game/cf-infra/issues/7)). Done on 2026-12-30, and online since the same day.

## Sources

- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/
- https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/best-practices/websockets/
- https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/
- https://developers.cloudflare.com/workers/observability/errors/
- https://nodejs.org/docs/latest-v26.x/api/permissions.html
- https://nodejs.org/docs/latest-v26.x/api/sqlite.html
- https://nodejs.org/dist/index.json
- https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_run_with_powershell
- https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies
- https://textslashplain.com/2026/04/28/smart-app-control/
- https://webcontainers.io/guides/browser-support
- https://webcontainers.io/enterprise
- https://github.com/maitrungduc1410/vivari
- https://scelar.com/blog/introducing-nodepod
