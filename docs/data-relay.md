# Running apps on users' computers, and reaching their data

**Status: approved by the owner on 2026-12-13, nothing built.** That includes the [decisions](#decisions-of-the-owner) below. Changed the same day: the store is the package of an author, not part of cf-infra. Until this is built, [delivery](delivery.md) works as described there and refuses apps that keep data. The approval does not open [cost admission](cost-admission.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The page** | Cloudflare, static files | Starts the download of the bootstrap script, and holds the list of apps and their files |
| **The launcher** | The computer of each user | Our program. Signs the user in, downloads the apps and runs them in Node.js |
| **The relay** | Cloudflare | Passes messages on. Keeps no data and runs no app code |
| **The store** | One computer of the owner | The [package of an author](#the-store). Keeps the data of every app |

When Ann adds an order:

1. Ann's browser sends the request to the launcher on her own computer.
2. The launcher passes it to the app, which calls `orders.handle(context)`.
3. The launcher sends that request to the relay.
4. The relay adds who sent it, and passes it to the store.
5. The store checks the item, saves it and answers. The answer goes back the same way.

If the store is not connected, the relay says so at once and `handle` answers `503`. That is accepted: apps do not keep data while the store is off.

Authors of apps see none of this. Where code runs is decided here. The contract only says what the [store](#the-store) must do.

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
2. The page starts the download of the script for her system at once. It also shows the line to run it, and a link for when the download does not start or the system was guessed wrong.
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
   | Save the launcher, which is inside the script, in the same folder | our folder has a launcher of the same or a newer version |
   | Start the launcher | it is already running |

5. The launcher opens Ann's browser to sign in, unless it still has a valid token. It then downloads new versions of the apps, starts them, and opens a page that lists them, or the app itself if there is only one.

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
- The launcher installs a newly pinned release next to the old one, and uses it from the next start. Node 26 had five security releases between June and December 2026, so a pinned version must not be left to age.

## Signing in

Access has **Managed OAuth** for programs that are not browsers. The launcher uses its standard authorization code flow, with the answer sent to `127.0.0.1`.

- The access token lasts 15 minutes and is renewed without asking. Access checks the policy again each time, so a removed user loses access within 15 minutes.
- The user signs in again after two weeks.
- The token tells the launcher nothing about the user. Our Worker reads the signed `Cf-Access-Jwt-Assertion` header that Access adds, checks its signature, audience and expiry, and tells the launcher the user ID and email.
- The launcher keeps the renewal token in a file that only this user of the computer can read. Apps never get it.

## How apps get to the computer

Our workflow publishes, and only the launcher downloads:

1. The workflow takes the package from GitHub Packages, installs its dependencies without running scripts, and checks it, as it does today.
2. It strips the types and puts the modules of the app and its dependencies into **one file**. This collects modules as today's build does, for Node.js instead of Workers. No bundler is needed, because the launcher unpacks the modules.
3. It uploads that file as a static file on the page, next to the list:

```json
{
  "node": { "version": "26.15.0", "sha256": { "win-x64": "…", "linux-x64": "…" } },
  "launcher": { "file": "/launcher-12.js", "sha256": "…" },
  "apps": [
    {
      "name": "lobby",
      "version": "1.4.0",
      "file": "/apps/lobby-1.4.0.json",
      "sha256": "…",
      "pathUrl": "http://lobby.localhost:4100/lobby/"
    }
  ]
}
```

The list also has what `wiring` says about each app: its class, what its constructor takes, the `fields` of its data, and which package is the store.

4. The launcher requests the list when it starts, and once a day while it runs. It downloads what is new, checks the hash, and unpacks it into its own folder. It refuses module names that lead out of that folder.

- Users never contact GitHub Packages. It needs a GitHub token even for public packages, and would give users packages that nobody checked.
- Users need no pnpm, and no install scripts run.
- The hash finds damaged downloads. It does not protect against someone who can change the page, because the list is there too.
- The build refuses native add-ons, which differ per system, and an app whose file is over 12.5 MiB, half of what Cloudflare accepts.

## Running an app

- Each app runs in a process of its own. The launcher has the local web server and the token, and only passes requests and answers to the app.
- **Address:** `http://<app>.localhost:<port>` followed by the declared path. The port is the same on every computer, because the contract says that `Mount` is decided at delivery and is the same for every instance. If another program uses that port, the launcher says so and stops.
- The server listens on `127.0.0.1` only. It refuses requests with another `Host`, and requests without a secret cookie that the launcher gives the user's browser. Otherwise other websites, and other users of the same computer, could use the apps as Ann. The app does not see the cookie.
- **Node's permission model** limits each app to reading its own folder. Other files, other programs and the network are refused. Node's documentation says that this stops mistakes, not malicious code.
- If no answer comes from the store within 10 seconds, `handle` answers `503`. The item may have been saved anyway. The launcher does not try again, because that could add an item twice.
- Log messages go to a file on the user's computer. The owner does not see them.

## The relay

```
a user's launcher ──WebSocket──► cf-infra (checks the sign-in) ──► cf-infra-relay ◄── cf-infra ◄──WebSocket── the host's launcher
```

- **One address**, `apps.gunesis.net`, with one Access application, for the page and every launcher.
- **The relay knows nothing of a store.** It connects computers: it passes a message to the computer that is the **host**, and the answer back. The host is the one computer that runs whatever may exist only once. Today that is only the `StateStore` class.
- **Two Workers** replace one Worker per app, which would be empty now that apps run on users' computers:
  - `cf-infra` has the static files and checks who signed in. It is the only one with addresses.
  - `cf-infra-relay` has only the Durable Object. `cf-infra` reaches it through a binding, which adds no Worker requests. It is separate because `cf-infra` is deployed again for every new app version, and deploying the Worker of a Durable Object can restart it and close all connections.
- **One WebSocket per device**, shared by all apps of that user. The host has one too.
- **Not server-sent events (SSE).** They only go from Cloudflare to the device, so every action would need a request of its own. A Worker cannot pass that on through the connection of another request, so each action would be a whole Durable Object request instead of a twentieth per message: about 34% of our ceiling instead of 4%, and at most about 15,000 actions a day.
- The Durable Object uses the WebSocket Hibernation API, no timers and no storage.
- The launcher connects when an app first uses data, and closes the connection after 10 minutes without use.
- The relay takes the user only from what our Worker verified, never from a message. The name of the app does come from the launcher. A changed launcher could name another app, but every user may open every app, so that gives nothing extra. This has to change if apps ever get users of their own.
- It refuses messages over 1 MiB from users and over 16 MiB from the host, half of what Cloudflare accepts.
- It closes a connection older than one hour at its next message, so that Access checks the user again.

Access must protect the **host name** instead of the Worker, because Access on a Worker refuses every WebSocket with `403`. It then covers only that host name, so previews and the `workers.dev` address must stay off, and the Worker must get no other address. The **Setup Cloudflare** workflow creates the Access application before any Worker exists, and turns on WebSockets, which were off for `gunesis.net`. `cf-infra-relay` gets no address at all.

## The store

**cf-infra does not store data.** The store is the package of an author, like any app: it implements `Bootstrap`, comes from GitHub Packages and passes the same checks. What makes it the store is a class that implements `StateStore`, which the scan sees in what `wiring` reports. The contract has that interface [since version 0.6.1](https://github.com/gunesis-game/cf-infra-app/issues/14), and the scan recognises the package.

If cf-infra is ever replaced, the next platform installs the same package and gives it the same files. Neither the apps nor the data change.

| cf-infra | The store package |
| --- | --- |
| Finds, checks and publishes the package | Checks items against their description, and adds `id` and `user` |
| Runs its `StateStore` class on the owner's computer | Keeps the items of each app apart |
| Carries each request there and the answer back | Decides the file format |
| Says which app, which interface and which user a request is for | Writes backups and restores them |
| Answers `503` if the store cannot be reached | |

- **There is only one store.** If the scan finds two packages with a `StateStore`, delivery fails and names both, and the store that was already published stays in use. Without a store, apps that keep data are refused.
- The launcher runs the class on the owner's computer, in a process of its own and only once, because two would write to the same files. The relay also accepts one host at a time and refuses a second one.
- The `Bootstrap` class of the package runs on users' computers, as for every app.
- The owner chooses two folders when the store is first started, one for its files and one for backups. The process may read and write those, read its own package, and nothing else: no other programs and no network. The launcher has the connection and the token.
- If the folder for its files is missing or empty later, the launcher asks the owner before it starts the store. Otherwise starting it on another computer would make all data look lost.
- The launcher takes the description of the items from the list on the page, never from a message, and the user from the relay.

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
| Durable Object requests | 500 for messages, 100 for connections, about 75 for the host's heartbeat | 4% |
| Durable Object duration | about 15 GB-s, assuming 10 ms per message | under 1% |
| Worker requests | about 100 for connections, and a few per user for signing in | under 1% |
| Rows written and data stored | none | 0% |

With the same number of connections, the ceiling is about 150,000 actions a day.

This is an estimate, not a limit. A faulty app could send messages without end. The launcher and the relay both limit how many a connection sends, but neither is a strict account-wide limit. Cost admission stays closed until there is one, and has to cover Durable Object requests and duration as well.

Nothing else costs money: Node.js comes from nodejs.org, and neither the script nor the launcher is signed.

## Risks

- **Authors are trusted more than before.** Their code runs on users' computers, where a malicious app that gets around Node's permissions can do what the user can. The contract's `check` does not look for malicious code.
- **The store can read the data of every app**, and it is written by an author. While there is no store, anyone who can publish a package of the organisation can become it, and an update of the store reaches the owner's computer like any other update.
- **Everything is on one computer.** While the owner's computer is off or asleep, no app can read or save data. If it is lost, everything since the last backup is lost.
- **Users have to install something**, with a script that Windows does not trust by itself.
- **Support.** Firewalls, antivirus programs and company rules can stop the launcher on a computer that we cannot see.

## Decisions of the owner

Made on 2026-12-13:

1. **Apps run in Node.js on each user's computer**, downloaded from our own page. Phones and tablets are not supported.
2. **A user can get around an app's own rules, and that is accepted.** Someone with technical skills can skip a rule such as "only Ann may delete orders", although the contract tells authors that an app can refuse a request. They cannot pretend to be someone else in stored data, and only people whom the owner approved can sign in.
3. **Only a computer of the owner may be the host**, because it can read the data of every app. This is a rule of the relay and not of the store, so the store gets no address, Access policy or secret of its own. Everyone who may use the apps can sign in at the same address, so Access does not enforce this rule. **How the relay recognises the owner's computer has to be decided before it is built.**
4. **The store backs up to a folder that the owner chose.** The folder should be synchronised to another computer. How often it does that and how many copies it keeps is up to the store package.
5. **An app may only read its own folder.** No other files, no other programs and no network, so an app cannot send data elsewhere. Apps that call other websites do not work. That can be allowed later. The store may also use its two folders.
6. **cf-infra does not store data.** It provides the infrastructure, such as the relay. The store is found by its interfaces, like everything else about a package, and there is only one.

## To find out first

The documentation that was read does not settle these, and the design depends on them:

- whether Managed OAuth accepts its token when a WebSocket opens;
- whether Managed OAuth is free. Other sources call it a beta; the Cloudflare documentation names no plan;
- whether the line that runs the script works with Smart App Control on;
- which browsers open `<app>.localhost` addresses without extra setup;
- whether the host's heartbeat, answered by Cloudflare without waking the relay, counts as a message. The estimate assumes that it does.

The first two need a Worker at `apps.gunesis.net` to test, so they need the owner's permission, and **Setup Cloudflare** has to run first.

Tried on 2026-12-13 with Node 24 on Windows, and removed again: an app in a process of its own, with permissions on and without the token, answered requests from a local server. Reading the user's files, writing files and starting a program were refused. Network access was not refused, because Node only does that since version 25. Node's built-in WebSocket client sent an `Authorization` header.

## Order of work

1. Run **Setup Cloudflare**, see [README.md](../README.md#setup).
2. Answer the questions above.
3. Build the launcher, the bootstrap scripts and the build for Node.js, for apps without data.
4. Decide how the relay recognises the owner's computer, build the relay, and let the launcher run the store. The store package itself is written by an author, in a repository of its own.
5. Let delivery publish to the page and accept apps that keep data. Remove the Worker host, and update [delivery.md](delivery.md).

All but the setup and the first two questions can be built and tested without uploading anything.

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
