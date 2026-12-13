# Running apps on users' computers, and reaching their data

**Status: approved by the owner on 2026-12-13, and partly built.** The launcher, the bootstrap scripts, the packing of apps, the page and its Worker exist and are tested, for apps that keep no data. The page is online since 2026-12-13, without apps. The relay is online since the same day, and a computer connects to it, and delivery accepts apps that keep data, but there is no store package yet, see [order of work](#order-of-work). The approval includes the [decisions](#decisions-of-the-owner) below, and [cost admission](cost-admission.md) is open for the page and the relay only. Changed the same day: the store is the package of an author, not part of cf-infra. How the page is made and published is in [delivery.md](delivery.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The page** | Cloudflare, static files | Starts the download of the bootstrap script, and holds the list of apps and their files |
| **The launcher** | The computer of each user | Our program. Signs the user in, downloads the apps and runs them in Node.js |
| **The relay** | Cloudflare | Passes messages on. Keeps no data and runs no app code |
| **The store** | One computer | The [package of an author](#the-store). Keeps the data of every app |

When Ann adds an order:

1. Ann's browser sends the request to the launcher on her own computer.
2. The launcher passes it to the app with Ann's identity. The app decides whether she may do this, and calls `orders.handle(context)`.
3. The launcher sends that request to the relay.
4. The relay adds who sent it, and passes it to the store.
5. The store gets Ann's identity too, and decides for itself in the same way. It checks the item, saves it and answers. The answer goes back the same way.

If the store is not connected, the relay says so at once and `handle` answers `503`. That is accepted: apps do not keep data while the store is off.

The way back is the same. If the code of an app needs what was saved, for example after a restart, it calls the `handle` of its `Hydration` interface. The launcher then asks the store for all items that Ann may see, with an ordinary `GET` in steps 3 to 5, and returns them to the app as the store gave them. It chooses, checks and keeps nothing. If the items cannot be brought back, `handle` throws an error, and an app that does not catch it answers `403` if the store refused, and otherwise `503`. What an app did not save is gone after a restart: keeping its state consistent is up to its author.

cf-infra says who Ann is, and never what she may do, see [who owns what](delivery.md#who-owns-what).

Authors of apps see none of this. Where code runs is decided here. The contract only says what the [store](#the-store) must do, and never where it or an app runs.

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
   | Download Node.js from nodejs.org into a folder of our own, and check it against the hash in the script | our folder has a working Node.js |
   | Save the launcher, which is inside the script, in the same folder | our folder has a launcher. It updates itself, so it is never older than the one in the script |
   | Start the launcher | it is already running |

5. The launcher runs in the background. It opens a page of its own in Ann's browser, at `127.0.0.1`, which goes to the sign-in unless the launcher still has a valid token. Access then asks once whether the launcher may act for her, and she clicks **Allow**. It then downloads new versions of the apps, and the page lists them. The page also has buttons to look for updates and to stop.

Ann keeps the script, and runs it again whenever she wants to start the apps. An old copy keeps working, because the launcher updates itself, Node.js and the apps from the list on the page.

- **The page and the scripts are static files behind Access.** Ann's browser is signed in already, so the download needs nothing extra, and it costs no Worker request.
- **No token in the script.** It is the same file for everyone, and anyone who got a copy would still have to sign in.
- **Unfinished installs:** the script downloads to a temporary name and renames it after the check, so that an interrupted install is not taken for a finished one.
- **An existing Node.js** on the computer is neither used nor changed.
- **Windows does not run scripts by default**, also not with **Run with PowerShell** in the File Explorer. `-ExecutionPolicy Bypass` allows this one script and changes no setting. A company can forbid it with a group policy.
- **Smart App Control**, if it is on, stops a downloaded `.ps1` file that is opened from the File Explorer, until the user removes the mark that Windows puts on downloads.
- **Removing everything:** the same script with `-Remove` on Windows or `--remove` on Linux.

### The Node.js version

- The contract sets the major version, in `engines` of the contract package.
- This repository pins the exact release and its hash for each system. It must be an LTS release.
- The pin is in `src/node-release.json`, with the hashes that nodejs.org publishes.
- The launcher installs a newly pinned release next to the old one. If it finds one, or a new launcher, before any app runs, it restarts itself at once. Otherwise the next start uses it. Node 26 had five security releases between June and December 2026, so a pinned version must not be left to age.

## Signing in

Access has **Managed OAuth** for programs that are not browsers. The launcher uses its standard authorization code flow, with the answer sent to `127.0.0.1`.

- The access token lasts 15 minutes and is renewed without asking. Access checks the policy again each time, so someone who is removed from the list is signed out within 15 minutes.
- The user signs in again after two weeks.
- The token tells the launcher nothing about the user. Our Worker reads the signed `Cf-Access-Jwt-Assertion` header that Access adds, checks its signature, audience and expiry, and tells the launcher the user ID and email, as `{ user, email }` at `/identity`. The launcher asks that once for every access token, so at most about four times an hour, and only while apps are used.
- The launcher keeps the renewal token in a file that only this user of the computer can read. Apps never get it.

## How apps get to the computer

Our workflow publishes, and only the launcher downloads:

1. The workflow takes the package from GitHub Packages, installs its dependencies without running scripts, and checks it, as it does today.
2. It strips the types (`src/app-packer.ts`) and puts the modules of the app and its dependencies into **one file**. No bundler is needed, because the launcher unpacks the modules.
3. It uploads that file as a static file on the page, next to the list (`src/site-builder.ts`):

```json
{
  "node": { "version": "26.15.0", "sha256": { "win-x64": "…", "linux-x64": "…" } },
  "launcher": { "file": "/launcher-4f1c….mjs", "sha256": "…" },
  "apps": [
    {
      "name": "lobby",
      "package": "@gunesis-game/lobby",
      "version": "1.4.0",
      "file": "/apps/lobby-9b2e….json",
      "sha256": "…",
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

`wiring` is what the function of that name in the contract package reports, without the names of files: what the constructor takes, the data that is kept for the app, and what brings it back. The [store](#the-store) also has `stateStore`, with the folders that it asks for.

4. The launcher requests the list when it starts, and once a day while it runs. It downloads what is new, checks the hash, and unpacks it into its own folder. It refuses module names that lead out of that folder.

- Users never contact GitHub Packages. It needs a GitHub token even for public packages, and would give users packages that nobody checked.
- Users need no pnpm, and no install scripts run.
- The hash finds damaged downloads. It does not protect against someone who can change the page, because the list is there too.
- The build refuses native add-ons, which differ per system, and an app whose file is over 12.5 MiB, half of what Cloudflare accepts.

## Running an app

- Each app runs in a process of its own, which starts with the first request and starts again if the app stops it. The launcher has the local web server and the token, and only passes requests and answers to the app.
- **Address:** `http://<app>.localhost:<port>` followed by the declared path. The port is the same on every computer, because the contract says that `Mount` is decided at delivery and is the same for every instance. If another program uses that port, the launcher says so and stops.
- The server listens on this computer only, at `127.0.0.1` and `::1`. Browsers can try the second one first, so nobody else may have it. It refuses requests with another `Host`, and requests without a secret cookie that the launcher gives the user's browser. Otherwise other websites, and other users of the same computer, could use the apps as Ann. The app does not see the cookie. Every app has a cookie of its own, which ends when the launcher stops. Browsers also say which site makes a request, and the launcher refuses those that another site makes, so one app cannot use another.
- A request of more than 16 MiB gets `413`. An answer can have any size, and goes to the browser while the app makes it.
- **Every app runs through the same code.** `src/launcher/app-runner.ts` has the processes, and `src/launcher/app/app-starter.ts` gives the constructor what it takes. Nothing there depends on which app it is.
- **At most one process of an app runs on a computer.** A new version starts after the earlier one has ended, which can finish its answers first, for at most a minute. Requests wait for that.
- **Node's permission model** limits each app to reading its own folder, and using the [folders that it asked for](#the-folders-of-an-app). Other files, other programs and the network are refused. Node's documentation says that this stops mistakes, not malicious code.
- If no answer comes from the store within 10 seconds, `handle` answers `503`. The item may have been saved anyway. The launcher does not try again, because that could add an item twice.
- Log messages go to a file per app on the user's computer, of at most 5 MiB, and one older file. The owner does not see them.

## The relay

```
a user's launcher ──WebSocket──► cf-infra (checks the sign-in) ──► cf-infra-relay ◄── cf-infra ◄──WebSocket── the host's launcher
```

- **One address**, `apps.gunesis.net`, with one Access application, for the page and every launcher.
- **The host is the only difference between computers.** The relay passes the requests for data to the one computer that is the **host**, and the answers back. `src/launcher/relay-host.ts` takes them there to the app that has a `StateStore`. No other part of the launcher knows about that app.
- **Two Workers** replace one Worker per app, which would be empty now that apps run on users' computers:
  - `cf-infra` has the static files and checks who signed in. It is the only one with addresses.
  - `cf-infra-relay` has only the Durable Object. `cf-infra` reaches it through a binding, which adds no Worker requests. It is separate because `cf-infra` is deployed again for every new app version, and deploying the Worker of a Durable Object can restart it and close all connections.
- **One WebSocket per device**, shared by all apps of that user. The host has one too.
- **Not server-sent events (SSE).** They only go from Cloudflare to the device, so every action would need a request of its own. A Worker cannot pass that on through the connection of another request, so each action would be a whole Durable Object request instead of a twentieth per message: about 34% of our ceiling instead of 4%, and at most about 15,000 actions a day.
- The Durable Object (`src/relay/`) uses the WebSocket Hibernation API and no timers. What it has to remember about a connection is kept with the connection, so it can be removed from memory at any moment. Its storage has one thing, the [count of the day](#the-limit-of-the-day).
- The launcher connects when an app first uses data, and closes the connection after 10 minutes without use.
- The relay takes the user only from what our Worker verified, never from a message. The name of the app does come from the launcher. A changed launcher could name another app, so the author of the store can rely on the user, but not on the name of the app.
- It refuses messages over 1 MiB from users and over 16 MiB from the host, half of what Cloudflare accepts.
- It closes a connection older than one hour at its next message, so that Access checks the user again. The launcher takes a new connection after 50 minutes, so that users do not notice.
- Limits: 2,000 messages per connection, five connections per user, and 2,000 requests an hour for all apps of one launcher.
- **Not for websites.** Any website can open a WebSocket with the cookies of a user who is signed in. Browsers then say which site it is, in the `Origin` header, and the Worker refuses every connection that has one. The launcher sends none.
- If the host cannot be reached, the app gets `503` at once. The host finds out with a message every minute whether its connection still works. The relay answers that itself. Cloudflare could do it without waking the relay, but then the count would miss those messages. It connects again after one second, and waits longer each time, up to five minutes.

### Which computer is the host

Everyone signs in at the same address, so without proof someone with a changed launcher could take the place of the store and receive the data of others.

1. The owner runs the script on that computer once, with `-RelayHost` on Windows or `--relay-host` on Linux. The launcher makes a key pair and prints the public key, as `HOST_KEY`.
2. The owner saves the public key as the repository variable `HOST_KEY`, and runs **Deliver** with `publish`. It is not a secret.
3. For each connection, the relay sends a random text, and the host signs it with the private key. Only then does the relay send it requests. A signature is worth nothing for another connection.

The private key is in `host.json`, next to the data: in `%LOCALAPPDATA%\cf-infra-data` or `~/.local/share/cf-infra-data`. That is outside the folder of the launcher, so removing the launcher keeps both, and moving that folder moves the store to another computer. Other users of the computer, the apps and the store itself cannot read it. If two computers have the same key, the one that connected last is the host, and the other stops its connection as the host until its launcher is started again.

Access must protect the **host name** instead of the Worker, because Access on a Worker refuses every WebSocket with `403`. It then covers only that host name, so previews and the `workers.dev` address must stay off, and the Worker must get no other address. The **Setup Cloudflare** workflow creates the Access application before any Worker exists, and turns on WebSockets, which were off for `gunesis.net`. `cf-infra-relay` gets no address at all.

## The store

**cf-infra does not store data.** The store is an app like any other: it implements `Bootstrap`, comes from GitHub Packages and passes the same checks. What makes it the store is that its constructor takes an interface that extends `StateStore`, which the scan sees in what `wiring` reports. The contract calls it the *state keeper*, and works this way [since version 0.7.0](https://github.com/gunesis-game/cf-infra-app/issues/17).

It is treated differently in two things only, and both are about where requests go: delivery allows just one, and the [host of the relay](#which-computer-is-the-host) runs it. In the launcher it starts, updates, gets its folders and shows its pages as every app does.

If cf-infra is ever replaced, the next platform installs the same package and gives it the same files. Neither the apps nor the data change.

| cf-infra | The store package |
| --- | --- |
| Finds, checks and publishes the package | Checks items against their description, and adds `id` and `user` |
| Runs it on one computer | Decides for itself what a user may do, like every app, and answers `403` if it refuses |
| Carries each request there and the answer back | Keeps the items of each app apart |
| Says which user a request is from, and which app and interface it is for | Decides the file format |
| Answers `503` if the store cannot be reached | Writes backups and restores them |

- **There is only one store.** If the scan finds two packages that take a `StateStore`, delivery fails, names both and publishes nothing, so the store that was already published stays in use. Without a store, apps that keep data are refused. If the store disappears while such apps are on the page, nothing is published either.
- It runs on one computer, because the contract allows one instance. The relay sends requests to [one host](#which-computer-is-the-host) at a time.
- Its own pages come from that same process, so they can only be opened on that computer. The launchers of other computers leave it out.
- The launcher remembers for each request for data which app and interface it is for, and `describe` gives the store that. It answers only for the request that the launcher made, so an app cannot imitate one.
- The process can read and write the [folders](#the-folders-of-an-app) that it asked for, read its own package, and nothing else: no other programs and no network. The launcher has the connection and the token.
- The launcher takes the description of the items from the list on the page, never from a message, and the user from the relay. If a user has another version of the app than that list, it gets the list again, at most once a minute.

### The folders of an app

An app can ask for folders through the contract, and its author chooses their names, such as `data` and `backup`. Today only a `StateStore` can ask for them. The launcher (`src/launcher/app-folders.ts`) makes `cf-infra-data/<app>/<name>`, and gives the app the same one after a restart and for every later version. No other app can reach it. The launcher never looks at what is in it, and never moves or deletes it, also not when the app or the launcher is removed.

The user can put one somewhere else, for example on another disk:

```powershell
powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\bootstrap.ps1" -Folder my-app/backup=D:\copies
```

```sh
sh ~/Downloads/bootstrap.sh --folder my-app/backup=/mnt/copies
```

- Run it once for each folder. Only the folder that is named changes.
- It moves nothing. To keep what is in the old folder, stop the launcher first and move the files.
- It refuses a folder that contains files of the launcher or `host.json`, or is inside one of theirs, because the app could then read the key.

### When the computer with the store is lost

What can be saved depends on the store and its copies, so put the folder for the copies on another disk.

1. On the new computer, run the script with `-RelayHost`, and with `-Folder` for the folder that has the copies. The launcher makes a new key and prints it.
2. Save that as the repository variable `HOST_KEY`, and run **Deliver** with `publish`. From then on the relay refuses the lost computer.
3. Restore the copies in the way that the store offers, such as on its own page.

If `host.json` and the folders were saved as well, put them in the same place on the new computer. Then the key stays the same, and steps 1 and 2 are not needed.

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
| Durable Object requests | 500 for messages, bringing saved data back included, 100 for connections, about 75 for the host's heartbeat | 4% |
| Durable Object duration | about 25 GB-s, with the 17 ms per message that was [measured](#measured) | under 1% |
| Worker requests | about 100 for connections, and a few per user for signing in | under 1% |
| Rows written, for the count | at most about 7,000, of 50,000 | 14% |
| Data stored | one number and a date | under 1% |

With the same number of connections, the limit is about 140,000 actions a day.

### The limit of the day

The relay counts every connection and every message, and stops at 90% of our ceiling, which is 14,490 requests a day (`src/relay/daily-count.ts`). It then closes every connection, because a message on an open one is charged even if nobody reads it, and refuses new ones until midnight in UTC, when Cloudflare's day starts too. Until then, the apps get `503` for their data, and everything else works.

- The last 10% is for attempts to connect while the relay is closed. The page's Worker then asks the relay only every ten minutes, and the launchers try less and less often, up to every five minutes.
- The count is never too low. It is saved a little ahead of the use, because every save is charged as well. So it can be a little too high, for example by about 290 requests a day for the message that the host sends every minute.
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
- **The store can read the data of every app**, and it is written by an author. While there is no store, anyone who can publish a package of the organisation can become it, and an update of the store is delivered like any other update.
- **Everything is on one computer.** While the computer with the store is off or asleep, no app can read or save data. What happens when it is lost depends on the backups of the store.
- **Users have to install something**, with a script that Windows does not trust by itself.
- **Support.** Firewalls, antivirus programs and company rules can stop the launcher on a computer that we cannot see.

## Decisions of the owner

Made on 2026-12-13:

1. **Apps run in Node.js on each user's computer**, downloaded from our own page. Phones and tablets are not supported.
2. **Authorization belongs to each app, and the store is an app like any other.** cf-infra only authenticates, and gives every app the identity. Each decides for itself what that user may do: an app before it hands a request over, and the store when it gets one. Neither has to know the rules of the other. A rule of an app can depend on stored data, because it can ask the store for the item first. An app runs on the computer of its user, so someone with technical skills can skip a rule in an app, and that is accepted. Nobody can pretend to be someone else, because the user comes from the sign-in.
3. **An app may only read its own folder.** No other files, no other programs and no network, so an app cannot send data elsewhere. Apps that call other websites do not work. That can be allowed later. An app may also use the folders that it asked for.
4. **cf-infra does not store data.** It provides the infrastructure, such as the relay. The store is found by its interfaces, like everything else about a package, and there is only one.
5. **The relay may store the count of the day**, and nothing else, so that its use has a strict limit.

## To find out first

The documentation that was read does not settle these, and the design depends on them:

- whether Managed OAuth is free. Other sources call it a beta; the Cloudflare documentation names no plan;
- whether the line that runs the script works with Smart App Control on;
- whether Firefox opens `<app>.localhost` addresses without extra setup. Chromium does: tried on 2026-12-13 with the launcher.

Settled on 2026-12-13 with the real relay: Managed OAuth does accept its token when a WebSocket opens. How to prove which computer has the store is solved, see [which computer is the host](#which-computer-is-the-host).

Tried on 2026-12-13 with Node 24 on Windows, and removed again: an app in a process of its own, with permissions on and without the token, answered requests from a local server. Reading the user's files, writing files and starting a program were refused. Network access was not refused, because Node only does that since version 25. Node's built-in WebSocket client sent an `Authorization` header.

## Order of work

1. Run **Setup Cloudflare**, see [README.md](../README.md#setup). Done on 2026-12-13.
2. Answer the questions above.
3. Build the launcher (`src/launcher/`), the bootstrap scripts (`src/bootstrap/`) and the build for Node.js, for apps without data. Done on 2026-12-13, and tested on Windows and Linux with a page that imitates Access.
4. Make the page, with the Worker that answers `/identity`, let delivery publish to it, and remove the Worker per app. Done on 2026-12-13, and uploaded the same day. Checked from outside: every path needs a sign-in, the Worker has no other address, and Access registers the launcher and sends it to the sign-in. The owner then tried it on Windows with Chrome: an account that is not on the list was refused, the script installed and started the launcher, and after **Allow** the launcher showed who was signed in. After **Deny** it said so, and a second try worked.
5. Build the relay, and let the launcher run the store. Done on 2026-12-13, in code and tests: two launchers on one computer share data through our Worker and relay, with Cloudflare imitated. The store package itself is written by an author, in a repository of its own.
6. Deliver the relay. Approved by the owner on 2026-12-13, to test it with the real Cloudflare. The computer that keeps the data connects also without a store, so that the connection can be tested. Online since the same day. Without its key in `HOST_KEY` the owner's computer was refused, and with it the launcher connected by itself. The relay [hibernates](#measured). Not tried yet with the real Cloudflare: an app that reads and saves data, and a second computer.
7. Let delivery accept apps that keep data. Approved by the owner and done on 2026-12-13.
8. Move to contract 0.7.1: the store became an app like any other, also in the launcher, where only the host of the relay knows it, and `Hydration` brings saved data back. Done on 2026-12-13, in code and tests.
9. Try the first store package and the first app that keeps data with the real relay, also from a second computer.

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
