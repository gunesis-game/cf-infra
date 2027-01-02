# The launcher, and the apps on users' computers

**Status: approved by the owner on 2026-12-13, built, and online.** The approval includes the [decisions](#decisions-of-the-owner) below. How the page and the apps are made and published is in [delivery.md](delivery.md), how apps send messages in [relay.md](relay.md), and how they keep files in [drive.md](drive.md).

## The idea

| Part | Where it runs | What it does |
| --- | --- | --- |
| **The page** | Cloudflare, static files | Starts the download of the bootstrap script, and holds the list of apps and the [registry](delivery.md#the-registry) |
| **The launcher** | The computer of each user | Our program. Signs the user in, downloads the apps and runs them in Node.js |
| **The relay** | Cloudflare | Passes [messages](relay.md#messages-and-channels) between the apps on all computers, and the answers back. Keeps no messages and runs no app code |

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

5. The launcher runs in the background. It opens a page of its own in Ann's browser, at `127.0.0.1`, which goes to the sign-in unless the launcher still has a valid token. Access then asks once whether the launcher may act for her, and she clicks **Allow**. The same tab goes on to Google, where she agrees that the apps may use their files in her Drive ([the channel `drive`](drive.md#google-drive)). If she says no, the apps work without it, and the page has a link to connect it later. The launcher then lets pnpm install the apps, and the page lists them. The page also has buttons to look for updates and to stop.

Ann keeps the script, and runs it again whenever she wants to start the apps. An old copy keeps working, because the launcher lets pnpm install new versions of itself, Node.js and the apps.

- **The page and the scripts are static files behind Access.** Ann's browser is signed in already, so the download needs nothing extra, and it costs no Worker request.
- **No token in the script.** It is the same file for everyone, and anyone who got a copy would still have to sign in.
- **Unfinished installs:** the file `current` names the project to run. It is written when pnpm is done, so an interrupted install is tried again.
- **An existing Node.js or pnpm** on the computer is neither used nor changed. Everything that ours downloads is in our folder.
- **Windows does not run scripts by default**, also not with **Run with PowerShell** in the File Explorer. `-ExecutionPolicy Bypass` allows this one script and changes no setting. A company can forbid it with a group policy.
- **Smart App Control**, if it is on, stops a downloaded `.ps1` file that is opened from the File Explorer, until the user removes the mark that Windows puts on downloads.
- **Removing everything:** the same script with `-Remove` on Windows or `--remove` on Linux. The folders of the apps stay. On Windows, `rd` of `cmd` removes the folders, because Windows PowerShell 5.1 cannot remove paths of more than 259 characters, which packages can have. It leaves what a junction leads to. If a program still uses something after about ten seconds, the script says what is left, and can be run again.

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

`wiring` comes from the function of that name in the contract package: what the constructor takes, the [channel](relay.md#messages-and-channels) that the app is on, if any, the channels that it sends to, the interface that gives it what was sent, and its folders.

3. The launcher requests the list when it starts, and once a day while it runs. It saves the files of the project in the folder `project`, and runs `pnpm install --frozen-lockfile` there (`src/launcher/installer.ts`). Then the apps run from that folder. If pnpm fails, what ran before goes on.

**There is one project, with one `node_modules`, and pnpm decides which versions are in it.** The launcher keeps no copies of it.

- **An update does not change what runs.** pnpm adds a folder for each new version, next to the one of the earlier version, and then changes the links. A program that runs, also Node.js itself, goes on with its own files.
- **Only the apps that an update changes start again**, each by itself: when its package is new, when something that it depends on is new, also indirectly, or when delivery lists it differently. `src/launcher/app-packages.ts` finds what an app depends on through the links of pnpm. A restart of the launcher starts all of them again.
- **Earlier versions are removed by `pnpm prune` and `pnpm store prune`**, after an update or a start, but only once nothing uses them: not while an app still works, and not while the launcher itself is an earlier version. Then it happens after a later update or the next start. Until then they take space.
- **pnpm must not do that by itself.** It would after a week, also with a version that runs, so the launcher turns that off with `modulesCacheMaxAge`.
- If the computer stops halfway through an update and the launcher is not complete, the bootstrap script installs it again.
- **What a file manager shows is too much.** pnpm links the files of `node_modules` to its own folder, and most programs count both. Measured on 2027-01-02, when there still was a project for every update: eight of them and pnpm's folder showed 12.8 GB, and used 1.65 GB.
- **The global virtual store of pnpm is not used.** With it, `node_modules` only has links to one folder for all projects, but there is only one project. Its paths are longer: with the packages of that day, 4,663 files would have a path of more than 259 characters, which many Windows programs cannot open, against 110 before.

- Users never contact GitHub Packages. It needs a GitHub token even for public packages, and would give users packages that nobody checked.
- pnpm gets the token of the launcher for our registry in an environment variable. It is never in a file, and no scripts of packages run.
- pnpm checks every download against the lockfile. That does not protect against someone who can change the page, because the lockfile is there too.
- Node.js does not run TypeScript below `node_modules`. `src/launcher/typescript.mjs` does that, for the launcher and the apps.

## Running an app

- Each app runs in a process of its own, which starts with the first request and starts again if the app stops it. The launcher has the local web server and the token, and only passes requests and answers to the app.
- **Address:** `http://<app>.localhost:<port>` followed by the declared path. The port is the same on every computer, because the contract says that `Mount` is decided at delivery and is the same for every instance. The port is also what makes sure that only one launcher runs: a second one cannot get it, asks the first to open the apps, and stops. If another program uses the port, the launcher says so and stops.
- The server listens on this computer only, at `127.0.0.1` and `::1`. Browsers can try the second one first, so nobody else may have it. It refuses requests with another `Host`, and requests without a secret cookie that the launcher gives the user's browser. Otherwise other websites, and other users of the same computer, could use the apps as Ann. The app does not see the cookie. Every app has a cookie of its own, which ends when the launcher stops. Browsers also say which site makes a request, and the launcher refuses those that another site makes, so one app cannot use another.
- **Programs that are not browsers** cannot use that address. They send to the channel of an app [over HTTP](relay.md#sending-over-http), also from the same computer. An app without a channel is only for browsers.
- A request of more than 16 MiB gets `413`. An answer can have any size, and goes to the browser while the app makes it.
- **Every app runs through the same code.** `src/launcher/app-runner.ts` has the processes, and `src/launcher/app/app-starter.ts` gives the constructor what it takes. Nothing there depends on which app it is.
- **At most one process of an app runs on a computer.** A new version starts after the earlier one has ended. Requests wait for that.
- **Before a planned stop**, the launcher calls the contract's `beforeStop` if the instance has one: when a new version replaces it, when the app is gone from the list, when it started [a program that its author did not name](#the-programs-of-an-app), and when the launcher stops or restarts itself (`src/launcher/app-process.ts`). From then on the app gets no new requests or messages, and the ones that it is handling may finish. Its stop context has the user signed in on this computer, and the files of the user, `produce` and `consume` accept it until `beforeStop` settles. The launcher ends the process once that and the requests are done, or after the **grace period of 20 seconds**, whichever is first, and logs it when the time was up. A crash, a forced stop, or a stop while nobody is signed in skips `beforeStop`. The grace period is decided at delivery (`deliver.ts`) and is the same for every app.
- **Node's permission model** limits each app to reading what is installed, which includes the code of the other apps, and using the [folders that it asked for](#the-folders-of-an-app). Other files and the network are refused, and so are other programs, except for an app that [asks for them](#the-programs-of-an-app). Node's documentation says that this stops mistakes, not malicious code.
- If somebody is subscribed but no answer comes within 10 seconds, `produce` throws an error. The message may have been handled anyway. The launcher does not try again, because that could do something twice.
- Log messages go to a file per app on the user's computer, of at most 5 MiB, and one older file. The owner does not see them.

## The folders of an app

An app that wants to keep something asks for a folder. The author declares an interface for each, and its name is the name of the folder. That is all the permission that is needed: cf-infra has no rules, options or checks of its own for them.

The contract asks for a path of each folder that exists, is the same one after a restart and for every later version, and that no other app can reach. So the launcher (`src/launcher/app-folders.ts`) gives the app `folders/<app>/<name>` in its own folder, and lets that app read and write there. It never looks at what is in it, and never moves or deletes it, also not when the app or the launcher is removed. The one exception is a file that the app itself [saves or fetches](drive.md).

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

## Risks

- **Authors are trusted more than before.** Their code runs on users' computers, where a malicious app that gets around Node's permissions can do what the user can. The contract's `check` does not look for malicious code.
- **Users have to install something**, with a script that Windows does not trust by itself.
- **Support.** Firewalls, antivirus programs and company rules can stop the launcher on a computer that we cannot see.
- **The programs of an app are not limited in what they do**, see [above](#the-programs-of-an-app). An app that asks for them has to be reviewed before it is published. Its list shows what to look at.

## Decisions of the owner

On 2026-12-13:

- **Apps run in Node.js on each user's computer**, downloaded from our own page. Phones and tablets are not supported.
- **Authorization belongs to each app.** cf-infra only authenticates, and gives every app the identity. Each decides for itself what that user may do: one before it sends a message, and another one when it gets it. Neither has to know the rules of the other. An app runs on the computer of its user, so someone with technical skills can skip a rule in an app, and that is accepted. Nobody can pretend to be someone else, because the user comes from the sign-in.
- **An app may only read its own folder.** No other files, no other programs and no network, so an app cannot send data elsewhere. Apps that call other websites do not work. That can be allowed later. An app may also use the folders that it asked for. The decision of 2026-12-29 changed this for programs.

On 2026-12-29:

- **An app may start other programs if it names them** in the contract. The launcher ends anything else and stops the app, does not end an app while its programs work, and asks before the user stops it then. The person at the computer is not asked about the list. See [the programs of an app](#the-programs-of-an-app).

## To find out

The documentation that was read does not settle these, and the design depends on them:

- whether Managed OAuth is free. Other sources call it a beta; the Cloudflare documentation names no plan;
- whether the line that runs the script works with Smart App Control on;
- whether Firefox opens `<app>.localhost` addresses without extra setup. Chromium does: tried on 2026-12-13 with the launcher.

Settled on 2026-12-13 with the real relay: Managed OAuth does accept its token when a WebSocket opens.

Tried on 2026-12-13 with Node 24 on Windows, and removed again: an app in a process of its own, with permissions on and without the token, answered requests from a local server. Reading the user's files, writing files and starting a program were refused. Network access was not refused, because Node only does that since version 25. Node's built-in WebSocket client sent an `Authorization` header.

## What was done

- Run **Setup Cloudflare**, see [README.md](../README.md#setup). Done on 2026-12-13.
- Build the launcher (`src/launcher/`), the bootstrap scripts (`src/bootstrap/`) and the build for Node.js, for apps without data. Done on 2026-12-13, and tested on Windows and Linux with a page that imitates Access.
- Make the page, with the Worker that answers `/identity`, let delivery publish to it, and remove the Worker per app. Done on 2026-12-13, and uploaded the same day. Checked from outside: every path needs a sign-in, the Worker has no other address, and Access registers the launcher and sends it to the sign-in. The owner then tried it on Windows with Chrome: an account that is not on the list was refused, the script installed and started the launcher, and after **Allow** the launcher showed who was signed in. After **Deny** it said so, and a second try worked.
- Let delivery accept every app that complies. Approved by the owner and done on 2026-12-13.
- Move to contract 0.11.0, and call `beforeStop` [before a planned stop](#running-an-app) ([cf-infra#3](https://github.com/gunesis-game/cf-infra/issues/3)). Done on 2026-12-18, and online since 2026-12-29 at the latest.
- Move to contract 0.12.0, and let apps give each other files, on the same computer or straight between two ([cf-infra#5](https://github.com/gunesis-game/cf-infra/issues/5)). Done on 2026-12-29, and replaced by Drive, below.
- Move to contract 0.13.0, and let apps [start the programs that they name](#the-programs-of-an-app) ([cf-infra#6](https://github.com/gunesis-game/cf-infra/issues/6)). Done on 2026-12-29, and online since the same day. Not tried yet with a real app that starts programs.
- End programs from the Microsoft Store that an app did not name too ([cf-infra#7](https://github.com/gunesis-game/cf-infra/issues/7)). Done on 2026-12-30, and online since the same day.
- Move to contract 0.14.1, with [Drive](drive.md) as one thing for private and shared files of any kind ([cf-infra#8](https://github.com/gunesis-game/cf-infra/issues/8)). Done on 2026-12-30, and online since the same day, without R2. [Not tried yet](drive.md#tried) with the real relay and Google.
- Remove everything on Windows also when a package has paths of more than 259 characters ([cf-infra#9](https://github.com/gunesis-game/cf-infra/issues/9)). Done on 2026-12-31, and online since the same day.

## Sources

- https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/managed-oauth/
- https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/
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
