# Running apps on users' computers, and reaching their data

**Status: approved by the owner on 2026-12-13, built, and online.** The launcher, the bootstrap scripts, the registry, the page, its Worker and the relay are online. Delivery accepts apps that keep data and apps that answer for them, but nobody has published one of those yet. So with the real Cloudflare, no question has gone through the relay, see [order of work](#order-of-work). The approval includes the [decisions](#decisions-of-the-owner) below, and [cost admission](cost-admission.md) is open for the page and the relay only. How the page is made and published is in [delivery.md](delivery.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The page** | Cloudflare, static files | Starts the download of the bootstrap script, and holds the list of apps and the [registry](delivery.md#the-registry) |
| **The launcher** | The computer of each user | Our program. Signs the user in, downloads the apps and runs them in Node.js |
| **The relay** | Cloudflare | Passes [questions about data](#state-and-hydration) and their answers between computers. Keeps no data and runs no app code |

When Ann adds an order:

1. Ann's browser sends the request to the launcher on her own computer.
2. The launcher passes it to the app with Ann's identity. The app decides whether she may do this, and calls `orders.handle(context)`.
3. The launcher sends that request to the relay.
4. The relay adds who sent it, and passes it to the computer where the [hub](#who-answers) runs, which is the app that answers.
5. The launcher there gives it to the hub, with Ann's identity. The hub decides for itself in the same way, and answers. The answer goes back the same way.

If that computer is not connected, the relay says so at once and `handle` answers `503`. That is accepted: apps do not keep data while it is off.

The way back is the same. If the code of an app needs what was saved, for example after a restart, it calls the `handle` of its `Hydration` interface. The launcher then asks through the relay for all items that Ann may see, with an ordinary `GET` in steps 3 to 5, and returns them to the app as they came. It chooses, checks and keeps nothing. If the items cannot be brought back, `handle` throws an error, and an app that does not catch it answers `403` if Ann was refused, and otherwise `503`. What an app did not save is gone after a restart: keeping its state consistent is up to its author.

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

5. The launcher runs in the background. It opens a page of its own in Ann's browser, at `127.0.0.1`, which goes to the sign-in unless the launcher still has a valid token. Access then asks once whether the launcher may act for her, and she clicks **Allow**. It then lets pnpm install the apps, and the page lists them. The page also has buttons to look for updates and to stop.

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
        "takes": ["Mount", "Orders", "SavedOrders"],
        "stateful": [{ "name": "Orders", "fields": [{ "name": "product", "type": "string", "list": false, "optional": false }] }],
        "hydration": [{ "name": "SavedOrders", "stateful": "Orders" }]
      }
    }
  ]
}
```

`wiring` comes from the function of that name in the contract package: what the constructor takes, the data that is kept for the app, and what brings it back. If the app asks for folders, `folders` has their names. If it [answers questions](#who-answers) of other apps, `relayed` names the interface for that. The process of the app uses that, to know when to say that it answers. The launcher only looks at it to refuse an app that says so without having declared it.

3. The launcher requests the list when it starts, and once a day while it runs. It saves the files of the project in a folder of its own, `projects/<hash>`, and runs `pnpm install --frozen-lockfile` there (`src/launcher/installer.ts`). Then the apps run from that folder. If pnpm fails, what ran before goes on. Old projects are removed at the next start.

- Users never contact GitHub Packages. It needs a GitHub token even for public packages, and would give users packages that nobody checked.
- pnpm gets the token of the launcher for our registry in an environment variable. It is never in a file, and no scripts of packages run.
- pnpm checks every download against the lockfile. That does not protect against someone who can change the page, because the lockfile is there too.
- Node.js does not run TypeScript below `node_modules`. `src/launcher/typescript.mjs` does that, for the launcher and the apps.

## Running an app

- Each app runs in a process of its own, which starts with the first request and starts again if the app stops it. The launcher has the local web server and the token, and only passes requests and answers to the app.
- **Address:** `http://<app>.localhost:<port>` followed by the declared path. The port is the same on every computer, because the contract says that `Mount` is decided at delivery and is the same for every instance. The port is also what makes sure that only one launcher runs: a second one cannot get it, asks the first to open the apps, and stops. If another program uses the port, the launcher says so and stops.
- The server listens on this computer only, at `127.0.0.1` and `::1`. Browsers can try the second one first, so nobody else may have it. It refuses requests with another `Host`, and requests without a secret cookie that the launcher gives the user's browser. Otherwise other websites, and other users of the same computer, could use the apps as Ann. The app does not see the cookie. Every app has a cookie of its own, which ends when the launcher stops. Browsers also say which site makes a request, and the launcher refuses those that another site makes, so one app cannot use another.
- **Programs that are not browsers** use an app [with a key](#programs-that-use-an-app).
- A request of more than 16 MiB gets `413`. An answer can have any size, and goes to the browser while the app makes it.
- **Every app runs through the same code.** `src/launcher/app-runner.ts` has the processes, and `src/launcher/app/app-starter.ts` gives the constructor what it takes. Nothing there depends on which app it is.
- **At most one process of an app runs on a computer.** A new version starts after the earlier one has ended, which can finish its answers first, for at most a minute. Requests wait for that.
- **Node's permission model** limits each app to reading what is installed, which includes the code of the other apps, and using the [folders that it asked for](#the-folders-of-an-app). Other files, other programs and the network are refused. Node's documentation says that this stops mistakes, not malicious code.
- If no answer comes through the relay within 10 seconds, `handle` answers `503`. The item may have been saved anyway. The launcher does not try again, because that could add an item twice.
- Log messages go to a file per app on the user's computer, of at most 5 MiB, and one older file. The owner does not see them.

### Programs that use an app

Anything on the computer that sends HTTP requests can use an app, such as a script, an editor or an agent. The launcher knows no protocol: it passes on the request and the answer like those of a browser.

1. Ann gives the program a name on the page of the launcher, and chooses the app. She gets the address and a key, which is shown once.
2. The program sends the key with every request, in the header `Authorization: Bearer <key>`.
3. The launcher checks it, removes the header, and passes the request to the app with Ann's identity. The app decides what she may do, as always. It is not told that a program asked.

- A key is for one program and one app, and opens nothing of the launcher itself. It lasts until Ann removes it or makes a new one for the same program and app, also after a restart.
- It acts for whoever is signed in to the launcher. If nobody is, the program gets `401`, and Ann has to sign in again.
- Any program that has the key can use that app as Ann, so it is as secret as a password. `programs.json` in the folder of the launcher has only its hash (`src/launcher/program-keys.ts`).
- The address works only on the same computer. Other computers and websites cannot reach an app, and apps cannot call each other, because they have no network.

## The relay

```
a launcher ◄──WebSocket──► cf-infra (checks the sign-in) ◄──► cf-infra-relay
```

- **One address**, `apps.gunesis.net`, with one Access application, for the page and every launcher.
- **All connections are alike.** Every computer has one WebSocket, shared by all its apps. Questions and answers go over it in both directions. There are no roles, and no code for one kind of computer only.
- **The relay only needs to know where questions go.** That is the computer where an app runs that [says that it answers](#who-answers). An answer goes back to the connection that asked.
- **Two Workers** replace one Worker per app, which would be empty now that apps run on users' computers:
  - `cf-infra` has the static files and checks who signed in. It is the only one with addresses.
  - `cf-infra-relay` has only the Durable Object. `cf-infra` reaches it through a binding, which adds no Worker requests. It is separate because `cf-infra` is deployed again for every new app version, and deploying the Worker of a Durable Object can restart it and close all connections.
- **In the launcher**, `src/launcher/relay-connection.ts` is the one class with the one WebSocket. `src/launcher/question-answerer.ts` answers the questions that come in, with the app here that said that it answers.
- **Not server-sent events (SSE).** They only go from Cloudflare to the device, so every action would need a request of its own. A Worker cannot pass that on through the connection of another request, so each action would be a whole Durable Object request instead of a twentieth per message: about 34% of our ceiling instead of 4%, and at most about 15,000 actions a day.
- The Durable Object (`src/relay/`) uses the WebSocket Hibernation API and no timers. What it has to remember about a connection is kept with the connection, so it can be removed from memory at any moment. Its storage has one thing, the [count of the day](#the-limit-of-the-day).
- The launcher connects when an app first uses data, and closes the connection after 10 minutes without use. While an app runs here that answers questions, it stays open, because one can come at any moment. Otherwise nothing comes that was not asked for, and an open connection with a message every minute would use about 0.7% of our daily limit for each computer.
- The relay takes the user only from what our Worker verified, never from a message. The name of the app does come from the launcher. A changed launcher could name another app, so the app that answers can rely on the user, but not on the name of the app.
- It refuses messages over 16 MiB, half of what Cloudflare accepts. The launcher refuses questions and answers over 15 MiB, because the headers come on top.
- It closes a connection older than one hour at its next message, so that Access checks the user again. The launcher connects again after 50 minutes, when nobody waits for an answer. While the computer that answers does that, apps get `503` for a moment.
- Limits: 2,000 messages per connection, without answers, five connections per user, and 2,000 questions an hour for all apps of one launcher.
- **Not for websites.** Any website can open a WebSocket with the cookies of a user who is signed in. Browsers then say which site it is, in the `Origin` header, and the Worker refuses every connection that has one. The launcher sends none.
- If nobody can answer, the app gets `503` at once. A launcher that has to stay connected finds out with a message every minute whether its connection still works. The relay answers that itself. Cloudflare could do it without waking the relay, but then the count would miss those messages. It then connects again at once. If that fails, it tries again with the next message, and less often while it keeps failing, up to every five minutes or so.

### Who answers

Questions go over the **Hub channel**. Its only rule is that one can answer on it at a time, for everyone. Who does is the **hub**, only while it runs and answers, so nothing in the list says which app it is. The channel does not know what the questions are about, or what an app does with them. The relay is not the hub: it only passes on what goes there.

An app answers questions if its author built it with the contract's interface for that. Nothing else decides it: no setting, no list, no key, and no choice of cf-infra.

1. The app is in the list like any other, on every computer. Delivery and the launcher do not treat it differently.
2. When a user opens it, its process starts. When its class then gets the object for that interface, the process tells the launcher that the app answers (`src/launcher/app/app-starter.ts`).
3. The launcher stays connected, and tells the relay so every minute. From then on the relay sends the questions there.
4. It ends when the launcher stops or the app disappears from the list. Then nobody answers until a user opens such an app again, also after a start of the computer. If the app crashes, or gets a new version, the next question starts it.

**Nobody takes the questions from an app that runs.** Everyone has the app in the list and can open it, which must not move the data. On one computer, the first app that says that it answers does so, and a second one gets no questions. It still shows its own pages. Between computers, the relay refuses a second one, also one of the same user, as long as the first says every minute that it answers. The second one writes that in `launcher.log`, and does not try again until its launcher is started again and the app opened. The relay takes another computer when the first is closed, or silent for two and a half minutes.

**Nobody takes over by itself either.** If the app that answered is gone, another one that is open already does not continue in its place, because it has other data. The apps get `503` until a user opens one. The contract leaves this to cf-infra ([cf-infra-app#19](https://github.com/gunesis-game/cf-infra-app/issues/19)).

**Everyone who can sign in is trusted with this.** If no such app runs, the first person on the sign-in list who opens one gets the questions of everyone, with the data in them. The list of people is the only protection, and which computer should do it is for them to agree on.

Access must protect the **host name** instead of the Worker, because Access on a Worker refuses every WebSocket with `403`. It then covers only that host name, so previews and the `workers.dev` address must stay off, and the Worker must get no other address. The **Setup Cloudflare** workflow creates the Access application before any Worker exists, and turns on WebSockets, which were off for `gunesis.net`. `cf-infra-relay` gets no address at all.

## State and hydration

An app can save state and return it, by answering on the [Hub channel](#who-answers). That is what its author made it for, and nothing that the channel knows. How it saves is up to the author too.

State and hydration are the two ways to reach it, and both are requests that the relay carries:

| | What goes to the hub | What comes back |
| --- | --- | --- |
| **State** (`Stateful`) | The request that the app handed over | The answer, as it is |
| **Hydration** (`Hydration`) | A `GET` for everything that the user may see | The items, for the code of the app |

With each request goes who the user is, and which app and interface it is for. The launcher there gives it to the hub.

**The hub is an app like any other.** It comes from GitHub Packages, passes the same checks, starts, updates and shows its pages like the rest, and decides for itself what a user may do.

- **There is one hub at a time.** The list can have more than one app that can be it, and a user decides which one to open. If none runs, the apps that keep data get `503`.
- **The data belongs to the computer where it runs.** On another computer the same app has other folders, so it starts with what is there, which can be nothing. cf-infra does not move data.
- The launcher remembers for each request which app and interface it is for, and `describe` tells that. It answers only for the request that the launcher made, so an app cannot imitate one.
- The launcher takes the description of the items from the list on the page, never from a message, and the user from the relay. If a user has another version of the app than that list, it gets the list again, at most once a minute.

If cf-infra is ever replaced, the next platform installs the same packages and gives them the same folders. Neither the apps nor the data change.

### The folders of an app

The author declares in the app's interface which folders it uses, and chooses their names. That is all the permission that is needed: cf-infra has no rules, options or checks of its own for them. Today the contract only has this for apps that answer questions.

The contract asks for a path of each folder that exists, is the same one after a restart and for every later version, and that no other app can reach. So the launcher (`src/launcher/app-folders.ts`) gives the app `folders/<app>/<name>` in its own folder, and lets that app read and write there. It never looks at what is in it, and never moves or deletes it, also not when the app or the launcher is removed.

Everything else is up to the app: what it writes and reads there, and whether and how it makes copies or brings them back.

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
- One action is two messages to the relay, the request and the answer: **0.1 request**.
- A relay that only waits is not charged, as long as it can hibernate.

Estimate for 10 users with 500 actions each per day, and 10 connections per user:

| Resource | Per day | Share of our ceiling |
| --- | --- | --- |
| Durable Object requests | 500 for messages, bringing saved data back included, 100 for connections, about 75 for the message every minute | 4% |
| Durable Object duration | about 25 GB-s, with the 17 ms per message that was [measured](#measured) | under 1% |
| Worker requests | about 100 for connections, and a few per user for signing in | under 1% |
| Rows written, for the count | at most about 7,000, of 50,000 | 14% |
| Storage | one number and a date | under 1% |

With the same number of connections, the limit is about 140,000 actions a day.

### The limit of the day

The relay counts every connection and every message, and stops at 90% of our ceiling, which is 14,490 requests a day (`src/relay/daily-count.ts`). It then closes every connection, because a message on an open one is charged even if nobody reads it, and refuses new ones until midnight in UTC, when Cloudflare's day starts too. Until then, the apps get `503` for their data, and everything else works.

- The last 10% is for attempts to connect while the relay is closed. The page's Worker then asks the relay only every ten minutes, and the launchers try less and less often, up to every five minutes.
- The count is never too low. It is saved a little ahead of the use, because every save is charged as well. So it can be a little too high, for example by about 290 requests a day for the message every minute from the computer that answers.
- If the count cannot be read or saved, the relay refuses everything.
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

So the relay does hibernate between messages. Nothing was measured yet with an app that reads or saves data, or with more than one computer.

Nothing else costs money: Node.js comes from nodejs.org, and neither the script nor the launcher is signed.

## Risks

- **Authors are trusted more than before.** Their code runs on users' computers, where a malicious app that gets around Node's permissions can do what the user can. The contract's `check` does not look for malicious code.
- **The app that answers sees the data of every app**, and it is written by an author. Anyone who can publish a package of the organisation can publish one, and [anyone who can sign in can run it](#who-answers).
- **Everything is on one computer.** While the computer that answers is off or asleep, or nobody opened the app there, no app can read or save data. What happens when it is lost is up to the hub.
- **Users have to install something**, with a script that Windows does not trust by itself.
- **Support.** Firewalls, antivirus programs and company rules can stop the launcher on a computer that we cannot see.

## Decisions of the owner

Made on 2026-12-13:

1. **Apps run in Node.js on each user's computer**, downloaded from our own page. Phones and tablets are not supported.
2. **Authorization belongs to each app.** cf-infra only authenticates, and gives every app the identity. Each decides for itself what that user may do: one before it hands a request over, and the hub when it gets one. Neither has to know the rules of the other. A rule of an app can depend on saved data, because it can get the item through `Hydration` first. An app runs on the computer of its user, so someone with technical skills can skip a rule in an app, and that is accepted. Nobody can pretend to be someone else, because the user comes from the sign-in.
3. **An app may only read its own folder.** No other files, no other programs and no network, so an app cannot send data elsewhere. Apps that call other websites do not work. That can be allowed later. An app may also use the folders that it asked for.
4. **cf-infra does not keep data.** It provides the infrastructure, such as the relay, which carries questions and answers.
5. **The relay may keep the count of the day**, and nothing else, so that its use has a strict limit.

Made on 2026-12-14:

6. **Only running an app decides that it answers questions.** The launcher and delivery know apps, and not what they do. No setting, key or list chooses the app or the computer, see [who answers](#who-answers).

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
5. Build the relay, and let a launcher answer its questions. Done on 2026-12-13, in code and tests: two launchers on one computer share data through our Worker and relay, with Cloudflare imitated.
6. Deliver the relay. Approved by the owner on 2026-12-13, to test it with the real Cloudflare, and online since the same day. One computer stayed connected then, to [measure](#measured) that the relay hibernates.
7. Let delivery accept apps that keep data. Approved by the owner and done on 2026-12-13.
8. Move to contract 0.7.1: the hub is treated like any other, and `Hydration` brings saved data back. Done on 2026-12-13, in code and tests.
9. Let only a running app say that it answers questions, without keys of computers or a setting. Done on 2026-12-14, tested, and online since the same day.
10. Try a hub and the first app that keeps data with the real relay, also from a second computer. Nobody has published one yet.
11. Move to contract 0.7.2, whose text says the same about who answers. Done on 2026-12-14, tested, and online since the same day.
12. Let [programs use an app](#programs-that-use-an-app) with a key. Done on 2026-12-14, in code and tests. Not yet tried with the first published app, `agent-nav-mcp`, which is for such programs.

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
