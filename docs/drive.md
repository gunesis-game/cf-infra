# Drive

**Status: the owner decided the idea on 2026-12-30, and most of the flow below. The manifest, private and shared files, WebRTC and Google Drive were built the same day ([cf-infra#8](https://github.com/gunesis-game/cf-infra/issues/8)), with contract 0.14.1, and are online since then. They are tested against imitations, and [not tried yet](#tried) with the real relay and Google. [Not built](#not-built) are R2, which needs an exception of its own, and the way back from the backup of the manifest.**

The code: `src/relay/manifest.ts` (the one that counts), `src/relay/drive-channel.ts` (what the launchers ask), `src/relay/drive-files.ts` (the contents in Google Drive), `src/launcher/drive/user-drive.ts` (where the contents of a file come from), `src/launcher/drive/manifest-copy.ts`, `src/launcher/drive/content-cache.ts`, `src/launcher/drive/peer-files.ts` and `src/launcher/drive/copy/` (WebRTC), `src/launcher/drive/drive-transfer.ts` (Google Drive), `src/launcher/drive/drive-care.ts` (tidying), `src/launcher/drive/app-files.ts` (what an app asks) and `src/launcher/app/relayed-user-files.ts` and `relayed-shared-user-files.ts` (what an app gets). The connection to Google Drive is in `src/relay/drive-tokens.ts` (the consent and Google's token), `src/relay/drive-seal.ts` (what the relay seals), `src/worker/relay-connector.ts` (passes the sealed copy on), `src/launcher/drive/drive-consent.ts` and `src/launcher/local-server.ts` (the consent after the sign-in), `src/launcher/drive/drive-requests.ts` (sends the messages) and `src/relay-platform.ts` (the secrets). The tests are `test/drive-channel.test.ts`, `test/launcher/drive.test.ts`, `test/launcher/app-files.test.ts` and `test/launcher/shared-user-files.test.ts`.

## What Drive is

Drive is where the files of the users are. It does not mean Google. The channel of the relay over which launchers use it is called `drive`, and that does not mean Google either. It is one thing for apps, with three parts that they never learn of:

| Part | What it is for | Always there? |
| --- | --- | --- |
| **WebRTC** | Brings a file straight from another signed-in user, or from the same one elsewhere. Always tried first, because the file costs nothing and never goes through Cloudflare | Only while somebody who has the file is connected |
| **R2**, not built yet | A copy of shared files, for when nobody who has the file can be reached | For a while. The oldest copies go first when it is full |
| **Google Drive** | Keeps the contents for long, in the Google Drive of the user who saved them, the **keeper** | While the keeper is connected |

Each launcher also keeps the files that it wrote or read in a folder of its own, which no app can use. Without that, it would have nothing to send to others. So everyone who has read a shared file can pass it on.

```
                       ┌─ 1. its own copy
app ──► launcher ──────┼─ 2. WebRTC, from anyone who has it
                       ├─ 3. R2, through the relay
                       └─ 4. Google Drive, through the relay, while the keeper is connected
```

## The whole flow

![Drive, from the sign-in to tidying: signing in, connecting to the relay, agreeing to Google Drive, saving a file, reading it over WebRTC or from Google Drive, and tidying](drive-overview.svg)

It shows what is built, so R2 is not in it. Grey is what happens outside the relay, purple goes through it, and green is a file that goes straight from one launcher to another. For a private file, the other launcher is always one of the same user. The parts are explained here:

| In the picture | Explained in |
| --- | --- |
| 1 to 3 | [The sign-in, with Drive](#the-sign-in-with-drive) and [the sealed copy](#the-sealed-copy) |
| 4 | [Saving a file](#saving-a-file) |
| 5 | [Reading a file](#reading-a-file) and [straight from another launcher](#straight-from-another-launcher) |
| 6 | [Tidying](#tidying) |

The words in front of a colon, such as `save`, are the [messages on `drive`](#the-messages-on-drive). The picture is text, so change it together with the code.

## Private and shared files

| | `UserFiles` | `SharedUserFiles` |
| --- | --- | --- |
| Whose they are | One user's | Nobody's, or everyone's. The owner decided that on 2026-12-30 |
| Who can read, change and remove them | That user | Everyone who gets them |
| What decides which files they are | The user, the app and the name of the interface | The channel and the name of the interface. The app does not matter |
| What a path stands for | A file of that user, so two users can both have `todo.md` | One file for everyone, so `photo.png` is the same one, whoever saved it |
| Who the keeper is | That user | Whoever saved the current contents. That gives them no say over the file |

- **Everyone on the channel whose app declares the same name gets them.** The owner decided that on 2026-12-30. Two different apps on the channel `family` that both declare `Album` have the same files. An app on another channel has others, and an app on no channel cannot have any. The author chooses both names, and nobody else can join them by accident, but any author who knows them can.
- **Saving a file as a shared one gives it away.** Who saved it cannot take it back, only remove it like everyone else.
- **Two users can change the same shared file at once**, which cannot happen to a private one in the same way. So a save says which [revision](#versions-and-staying-in-step) the change was made from. If the file has another one by then, the relay refuses, and the app reads the new contents first. Otherwise the change of one of them would be lost without anybody noticing.
- **The keeper has the contents in their own Google Drive, and does not own them.** The owner decided that on 2026-12-30. If the keeper leaves cf-infra or deletes them there, they are only left in R2 for a while, and with those who opened the file. Two other ways were left out: everyone who opens a file keeps it too, which uses the space of all of them and can be added later, and one Google account for everything, for which the relay would need a token that works without the sign-in of a user.
- **The keeper changes with the contents.** If Ben changes a file that Anna saved, the new contents are in his Google Drive, and the earlier ones go from hers. That can only happen when she is connected, so her launcher [tidies](#tidying) then.
- **Everyone can remove every shared file**, for everyone. Its contents are then in the bin of the keeper's Google Drive for 30 days, and nowhere else.
- **An app can have rules of its own**, such as who may remove something. But it runs where the user is, so such a rule stops mistakes and not somebody who wants to get around it.

## Only identities

**Drive knows users, and no computers.** The owner decided that on 2026-12-30. The manifest, the messages, the logs and the contract have no name, number or address of a computer or device, and nothing says how many a user has.

- **A user is the `Identity` that Cloudflare Access verified**, which the relay takes from the connection. Nobody can say that they are someone else.
- **A user who is connected twice is still one user.** For a private file, the relay asks all connections of its user, and the first that has the file answers.
- **To pass an answer back**, the relay uses the random number that it gives every connection. It is new each time, goes into no storage or log, and belongs to no computer.
- **One thing cannot be hidden:** two launchers that connect over WebRTC learn each other's IP address, as with every direct connection. They use it for that copy, and keep it nowhere.

## One manifest

**There is one manifest of everything in Drive**, the idea of the owner on 2026-12-30. It says which files exist, and which version is the current one. WebRTC, R2 and Google Drive only have the bytes. What is not in the manifest does not exist, whatever is still in R2, in Google Drive or with a user.

| For each file | Why |
| --- | --- |
| The app of a private file, or the channel of a shared one. Then the name of the interface, and the path and name of the file | What it is called |
| The user, only for a private file | Whose it is |
| The user who saved the current contents, and when. For a shared file also their email address | Whose Google Drive has them. The contract gives apps the `Identity` of who saved a shared file |
| The [address](#addressed-by-content) of its contents, and the size | Where the contents are, wherever they are kept |
| Its version, which is the number of the change that made it | What is newer, and the revision that apps get |

With R2, it will also say for each address whether R2 has it, when that was last used, and the addresses of its parts if it has more than one.

- **The relay has the only one that counts**, in the storage of its Durable Object. That does one thing at a time, so two changes cannot cross each other.
- **It has a row for each file. It is not a file itself**, in R2 or in Google Drive. A file would have to be written again as a whole for every change, two changes at once could lose one, and it would be read again and again.
- **Every launcher has a copy of all of it.** Each change has a number, one higher than the last. The relay sends a change to every connected launcher, and Cloudflare does not charge for messages that go out. A launcher that connects says which number it has, and gets what came after it.
- **It is the same for everyone, also for private files.** The owner decided on 2026-12-30 that this is no risk, because it has names and no contents. So everyone who can sign in can find the names, sizes and times of all files, and the email address of who saved a shared one. An app still only gets the entries that are meant for it.
- **The contents of a private file only go to its user.** The relay passes a request for one only to connections of that user, and answers nobody else from Google Drive. It takes the user from the connection, never from the request. A private file never goes to R2.
- **It does not say who has a copy of a file.** That changes all the time, and somebody who has gone cannot say so. Those who are connected are asked when somebody wants the file.
- **A removed file leaves its entry for 30 days**, marked as removed, so that launchers that were away hear of it. A launcher that was away for longer gets everything again.
- **Before a launcher uses its copy of the manifest, it asks the relay what changed.** That is one message. The contract promises that a file is seen everywhere once it is saved, and a launcher can have missed a change without knowing.
- **If it is lost**, Cloudflare can put the storage of the Durable Object back to any moment of the last 30 days. The files themselves are not touched by that.

It costs nothing. An entry is a few hundred bytes, and 32 more for each part of a large file, so 100,000 files are about 30 MB of the 5 GB that is included, and a change is a few rows of the 50 million a month.

## Addressed by content

**Contents are kept under an address that is calculated from them: their SHA-256.** The owner decided that on 2026-12-30. Names and paths are only in the manifest, which says which address each of them has now.

```
manifest                                         contents
shared / album / holiday/photo.png   ──►  9f2c…    in R2, in Google Drive, with launchers
shared / album / best.png            ──►  9f2c…    the same contents, kept once
Ben    / notes / todo.md             ──►  41ab…    private
```

- **What is at an address never changes.** Other contents have another address. So a copy cannot be out of date, only not wanted any more, and whoever gets it can check it by calculating the address again.
- **Renaming or moving a file only changes the manifest.** Nothing is sent. The same goes for a user who saves contents that their Google Drive has already.
- **The same contents are kept once** in R2 and with each launcher, whoever saved them and under however many names. In Google Drive they are once in the Drive of each keeper.

**Binary files need nothing else.** An address is calculated from bytes, and whether they are a text or a photo makes no difference. Only size does:

- **Now, every file is one piece**, with one address. The next two points come with R2.
- **A larger file than 8 MiB** has the address of the whole, and is also cut into parts of 8 MiB with an address each. That is how it is sent anyway. Every part is checked when it arrives, an interrupted copy goes on with the parts that are missing, and parts can come from several users at once.
- A change in the middle of a large file changes one part, but an insertion moves everything after it, and all of those parts are new. Cutting by content instead of by size would avoid that. It is more work, and does nothing for photos, videos and archives, which change as a whole. So it is not proposed.

| Where | How the address is used |
| --- | --- |
| Launchers | A folder with a file for each address |
| R2 | An object for each file of one piece, and for each part of a larger one, with the address as its key. R2 calculates the SHA-256 itself when it gets one, and refuses contents that do not fit |
| Google Drive | A whole file for each address, in the folder `cf-infra`, with the address as its name and without an extension or a type. The address is also in a property of the file, so that the relay still finds it after somebody renamed it. Google calculates the SHA-256 too, and the relay compares it |

**Nobody sees a readable name in Google Drive either.** The owner decided that on 2026-12-30: names like these tell users that the files are managed by the system, and are not theirs to move, rename or delete. It is a sign and not a lock, so what happens if they do it anyway is [below](#changing-and-removing).

**An address is not a permission.** Everyone has the manifest, so everyone knows the addresses of private files too. Two rules follow, and the relay keeps both:

1. **Nobody gets contents by asking for an address.** They ask for an entry of the manifest, and the relay checks that this user may have that entry.
2. **Nobody saves by only naming an address.** Otherwise somebody could save a file of their own with the address of Anna's private one, and then read it as theirs. The relay gives a receipt for contents only once they are in the Google Drive of that same user, and a file is only saved with one. The sending is only skipped if that Google Drive has the contents already.

Everyone can also see that two files have the same contents, or that a private file is the same as one that they have themselves.

## Saving a file

1. The app gives the file to its launcher, which keeps a copy under its address. If the file changes meanwhile, nothing is saved.
2. If the Google Drive of this user does not have the contents yet, the launcher sends them in parts, and the relay writes each part there. When Google has all of it, and its SHA-256 is the address, the launcher gets a receipt, which is sealed for this user and valid for an hour.
3. The launcher saves the file with the receipt, and for a shared one with the revision that it changed. The relay compares that and changes the manifest in one step, and tells every connected launcher. Only then is the file saved. If something fails before that, the earlier address stays the current one, and the contents that no file got are [tidied](#tidying) away.

With R2, the relay will write each part of a shared file there too, so that the launcher sends everything once. The rest of this section is about that.

**The copy in R2 has to be made while the user who saves is connected, not when they leave.** Somebody whose connection ends suddenly says nothing before. Afterwards nobody can fetch the contents from the Google Drive of the keeper, because only their own connection opens it. So R2 is filled when a file is shared, and only read when WebRTC does not work.

When R2 is full, the copies that were not used for the longest time make room. So a file only finds no room if it is larger than the whole ceiling, or if the writes of the month are used up. It is still shared then. Others get it over WebRTC from anybody who has it and is connected, or, if that cannot connect, from Google Drive while the keeper is connected. Otherwise it is not available for the moment.

## Versions, and staying in step

**Only the relay changes the manifest, and it gives every version its number.** So nobody is ever ahead of it. Contents have no version at all: an address is there or it is not. That leaves little that can be out of step.

**The revision that the contract gives apps for a shared file** is the random number of the manifest together with the number of the change. The contract asks that a revision never comes back, and an address could: Anna changes a file, Ben changes it back, and it has the earlier address again. The number of a change is counted for the whole manifest and not for each file, so it does not start again after a file was removed, also when its entry is gone. The random number is replaced when the manifest is put back to an earlier moment, so no revision is given twice after that either.

What can be out of step:

| What | How it is noticed | What happens |
| --- | --- | --- |
| **A launcher has an old manifest** | It connects and says the number of the last change that it has, or asks about a file before it uses its own copy | It gets the changes that it missed, which are entries and not files. It fetches contents only when an app wants them |
| **R2 does not have the address**, because its copy failed or there was no room | The manifest says so | The next way is tried. The relay asks the keeper for the contents when they are connected, or else somebody who has them |
| **Google Drive has the contents, and no file does**, because the launcher stopped in between | It finds them when it [tidies](#tidying) | They go into the bin after an hour, and the app has to save again |
| **Google Drive does not have the contents of a file**, because the user removed or changed them there | The same way | The launcher sends them again, if it has them |
| **Contents that no file has any more** | When it tidies. For R2, by comparing it with the manifest once a day, which is one request for every 1,000 objects | They are removed after an hour, so that somebody who is reading can finish |

- **In Google Drive, contents that are not needed any more go into the bin**, from which the keeper can take them back for 30 days. Until then they use the keeper's space.
- **Without a connection, an app cannot save.** It gets an error, as now with `UserFiles`. Otherwise a launcher would have a version that nobody knows of, and two of them could differ.
- **When a user saves the same private file from two places at once**, the relay takes one after the other, and the last complete one is the current version, as the contract says now. For shared files, the relay refuses the later one instead, as [above](#private-and-shared-files).
- **After the manifest was put back to an earlier moment**, launchers could be ahead of it, which happens in no other way. So the manifest has a random number of its own that is then replaced. A launcher that sees another one throws away its copy of the manifest and gets everything again.
- **Without the manifest, nobody knows which contents are which file.** That makes it the most important part of Drive. So there are three places to get it back from: any moment of the last 30 days at Cloudflare, the copy of every launcher, and the [backup](#the-backup-of-the-manifest) in Google Drive. Only the first is ready to use. The other two have the data, and [nothing that puts it back](#not-built).
- **Apps only see the current version.** The addresses of earlier ones could be kept in the manifest later, which would be all that a history needs, apart from the space.

### Tidying

**The launcher starts it, a minute after a change of a file that its user keeps or kept, and a minute after it connects.** No alarm or schedule is needed for it. In the Google Drive of that user, the relay then puts contents into the bin that are more than an hour old and that no file has, writes the backup if it changed, and says which contents are missing. The launcher sends those again if it has them. It then removes from its own folder what no file has any more, and what was not used for the longest time if there is more than 5 GB.

## The backup of the manifest

**Every user's Google Drive also has the entries of the files that it keeps**, private and shared, in one file with the name `manifest` next to the contents. The owner decided on 2026-12-30 that Google Drive has a backup of the manifest. So the Drive of each user is complete by itself: the contents, and what they are called.

- **It is a backup and never the truth.** The relay writes it, and reads it only to rebuild a manifest that is lost. In normal use nobody looks at it, so there are never two that count.
- **Only those entries**, and not the whole manifest. The relay can only reach the Drive of a user who is connected, so a whole one would be old in the Drive of everybody else. Together, the parts are the whole.
- **When:** a minute after the last change of that user, so that many changes make one write. If the user has gone by then, it is written when they connect again.
- **It is replaced each time.** It is the only file in Drive whose contents change under one name. Google keeps the earlier ones for up to 30 days.
- **Rebuilding is not built.** It is to happen user by user, when each of them connects, and to be started by the owner of cf-infra, never by itself. Until somebody has connected, their files are missing. The relay takes the user from the connection, and only accepts entries whose contents are in that same Google Drive. So nobody can get the files of others by changing their backup.
- **What can be missing afterwards** are the last changes before the loss, if the backup was not written yet. Their contents are still there, under addresses without a name.

## Reading a file

**Every file goes over WebRTC first, small or large, shared or not.** The owner decided that on 2026-12-30. R2 and Google Drive are only read when WebRTC cannot bring the file. There is no rule by size or kind.

The launcher takes the first of these that works, and calculates the address of what it got every time. So it does not matter who sent the file.

1. **Its own copy** of the address that the manifest has for the file.
2. **WebRTC.** The launcher asks the relay who has the contents of this entry. The relay passes that on to the connected launchers, and the first that answers sends the file. Before that, the two launchers tell each other through the relay how they can be reached, in one short message each. Then they connect, and the file goes straight from one to the other, and not through the relay.
3. **R2**, in parts through the relay. Not built yet.
4. **Google Drive**, in parts through the relay, if the keeper is connected. With R2, the relay fills that again on the way, if the file is shared.
5. **None of them.** The app learns that the file is not available now, and can try again later.

If a direct connection did not work, the launcher does not try that one again for ten minutes, tries at most two others, and goes on with the next step. Some networks allow no direct connection, and there is no TURN server because that could become a cost.

The same steps bring a private file to its user, wherever they are signed in. Only connections of that user are then asked in step 2, and there is no copy in R2 for step 3.

## Straight from another launcher

- **A launcher can only be asked while it is connected to the relay.** That is while an app of it is subscribed to a channel, and for ten minutes after an app used the relay.
- **The WebRTC library** is `node-datachannel`, because Node.js has none. The owner allowed that on 2026-12-29. It is the only dependency of the launcher, native code of about 7 MB, with a package for each system and no install scripts. Delivery puts it in the project that every computer installs. The first project of the bootstrap script does not have it, so the launcher takes it from the one that was installed last.
- **A process of its own does the copying.** The library reads what strangers on the internet send, and the launcher has the sign-in of the user. The process gets one file and the two setup messages, and never a token. Node's permissions let it use only that file, the network and the library. If it crashes, only the copy fails.
- **One message each way.** The launchers wait until they know their own addresses, at most three seconds, and send everything at once. The messages have the fingerprints of both certificates, and come over connections that Access opened, so each side knows that the other is the one that the relay chose.
- **Nothing piles up.** The side that gets the file says how far it is, and at most 8 MiB are on their way. A connection has 8 seconds to open. After that, 30 seconds without a sign of the other side end the copy. One that goes on has no limit.
- **At most 4 files are fetched and 16 sent at a time**, because each has a process. Others wait for their turn, or are asked from somebody else.
- **STUN** tells a launcher its public address. It is `stun.cloudflare.com`, which is free and unlimited, and sees that address. The owner allowed it on 2026-12-29.
- **Without TURN**, some networks allow no direct connection. Published figures for calls that need it are mostly between 20% and 30%, and of doubtful quality. Those files come from Google Drive. Cloudflare's TURN has 1,000 GB free, and bills $0.05 for each GB after that without a hard stop.
- **Windows can ask** whether Node.js may use the network.

## The files of an app

- **A file arrives whole or not at all.** It is written in `incoming`, a folder of the launcher that no app can use, on the same disk, checked, and then moved to its place. What a sudden end left there is removed at the next start.
- **Only files in the folders of the app.** The launcher can read more than the app can, so it resolves the real path, links included, and refuses anything outside the folders that this app declared. A path that is outside as it is written is refused before anything is looked up, so an app does not learn which files exist.
- **A file that was just written** has to rest for 50 ms before it is saved. File times on Windows count in steps of up to 16 ms, so a later write could look like the earlier one.

## Changing and removing

- **Who may do it** is [above](#private-and-shared-files): the user of a private file, and everyone for a shared one.
- **A new version** goes the same way as a new file. The manifest then has another address for it.
- **Removed:** the relay changes the manifest, and gives the contents to nobody from then on. The launchers remove their copies when they [tidy](#tidying). What an app has already put in its own folder stays.
- **Moved or renamed by the keeper in Google Drive itself:** nothing changes, because the relay finds a file by its property.
- **Deleted there:** the keeper's launcher notices it when it tidies, and sends the contents again if it has them. Until then the keeper can take them out of the bin. If nobody has them, the file is lost, and apps are told that it is not available.
- **Changed there:** then its SHA-256 is no longer the address, so the relay does not use it. The manifest stays as it is, and the contents come back in the same way. So a file can only be changed through an app.

## What the relay does

- It still has no channel for this but `drive`, and nobody subscribes to that. Launchers get news because they are connected. They have no channels of their own any more.
- **It keeps the [manifest](#one-manifest) in its storage**, next to the count of the day.
- **It keeps the ceilings.** It refuses more than 5,000 changes a day, and a manifest of more than 2.5 GB. With R2 it will do the same there, because Cloudflare does not stop R2 and its spending limits do not cover it. It reserves the space before the first part, and removes the copies that were not used for the longest time.
- **It never sees a file that goes over WebRTC**, only the messages that set it up.
- **It passes no name on** when it asks who has some contents: only their address. The answer of a launcher is a random number, which is of no use after the connection ended.
- The owner of the Cloudflare account can read the manifest, and will be able to read what is in R2.

## Google Drive

Everyone who signs in already has a Google account, because the sign-in list only takes Google. But Cloudflare Access cannot give an app access to Drive:

- The Google provider of Access only asks Google for the name and the email address, and has no setting for more. We may not change or replace it anyway.
- Access never passes on the tokens of Google. It keeps the email address and gives out its own token.

An app that asks Google itself would keep a Google token that works without Cloudflare. If somebody is taken off the sign-in list, that token would still work. **Drive must never work without the sign-in of Cloudflare.**

### How it is connected

The user agrees to Drive after the launcher's sign-in, in the same browser tab, once. After that, Drive is a channel, `drive`, that the relay answers itself, as the user of the connection.

```
the app ──► launcher ──WebSocket──► cf-infra-relay (Durable Object) ──HTTPS──► Google
                          ▲
       opened with the Access token and the sealed copy of the Google token
```

- **Everything of Drive is in the relay.** Only `cf-infra-relay` has the Google client secret and the key for sealing. There is no new path on `apps.gunesis.net`.
- **The Google token never leaves Cloudflare.** The launcher keeps a sealed copy: the token, encrypted with the relay's key. Without the relay, the copy is of no use, also not to Google.
- **Apps never see it, nor Google.** An app only has the contract's `UserFiles` and `SharedUserFiles`. The launcher implements it with messages on `drive`, which only it sends. If cf-infra kept the files somewhere else, no app would notice ([AGENTS.md](../AGENTS.md)).

### Where it runs

The relay is one Durable Object for everyone: the Worker `cf-infra` always asks for the one named `relay`. The Worker checks the Access token, passes the WebSocket on to it, and is not involved after that. Messages go straight between the launcher and the Durable Object, which uses Cloudflare's hibernation for WebSockets, so it sleeps while nothing comes.

The calls to Google are made in the Durable Object, while it handles a message on `drive`. That is the only place that knows the user of each connection.

### The sign-in, with Drive

The steps of [the launcher's sign-in](launcher.md) stay as they are. Google answers the launcher the same way Access does: on `127.0.0.1`.

1. The launcher signs in with Access as now: the user signs in with Google, Access checks the list and asks whether the launcher may act for the user, and the launcher swaps the one-time code for its tokens.
2. The launcher opens its connection to the relay, as now.
3. **New:** if the launcher has no sealed copy that works, it sends `start` to `drive`, with a random value. The relay answers with an address at Google, with the email address of the connection as `login_hint`, the narrow permission `drive.file` (files that the apps make, or that the user opens with them), `openid email` so that Google says whose account it is, and `http://127.0.0.1:4100/drive-connected` as the return address. 4100 is the launcher's port, the same for everyone (`settings.json`).
4. The launcher sends the browser tab of the sign-in on to that address. The user agrees at Google, and Google sends the browser back to the launcher with a one-time code and the random value.
5. The launcher checks the random value, and sends `connect` to `drive`, with the code.
6. The relay exchanges the code with the client secret, and checks that Google says the email address is verified and the same as that of the connection. Otherwise it keeps nothing.
7. The relay seals the token of Google with the user, keeps it with this connection, and answers with the sealed copy. The launcher keeps it in its own folder, next to the sign-in, and shows the apps.

The code is of no use to anyone who catches it, because the exchange needs the client secret, which never leaves the relay. If the user says no at Google, the tab goes on to the apps, and `drive` answers `401` until the user connects Drive with the link on the launcher's page (`/drive`). The launcher keeps the copy in `drive.json`, with the user it is for.

**At every launch**, also when the launcher restarted itself after an update, the first page that it shows once it has the apps sends one `check` to `drive`. If the answer is `401`, what the user agreed to has ended, and the tab goes on to Google. After a sign-in, the tab also waits for the apps before it goes there: until then the launcher can still update and restart itself, and the new one would refuse what the user brings back from Google. This happens every 7 days while the Google client is in testing ([below](#googles-rules)). If the user does not answer there, the next launch asks again. If they say no, the launcher removes its copy and does not ask again. If the relay or Google cannot be asked, the page shows the apps. After that it does not check, so the page can still say that Drive is connected until the next launch.

Apps cannot send to `drive`: the launcher refuses it. The [address of the channel](relay.md#sending-over-http) refuses programs.

### The sealed copy

The launcher sends the sealed copy with its Access token when it opens the WebSocket. The Worker `cf-infra` passes it on to the relay with the identity, without opening it. The relay keeps it with the connection, as it keeps the identity, and in no storage. When it opens the copy, it checks that it is of the user of the connection.

### When somebody is taken off the list

- The launcher gets no new Access token within 15 minutes, because Access checks the list again at each renewal. Without it, there is no new connection, and no Drive.
- A connection that is open stays open until the relay closes it, after one hour at most. That is as for all messages now.
- The sealed copy on the computer is of no use without a connection that Access opened, and Google does not accept it.
- The user can also take the permission back in their Google account.

### Google's rules

From the docs of Google on 2026-12-17:

- `drive.file` is a non-sensitive scope. It needs no security assessment, only Google's basic verification of the app.
- While the app is in testing, at most 100 test users can use it, and their permission ends 7 days after they agree. Every user then connects Drive again.
- Whether an app with only non-sensitive scopes can be published without that basic verification was not clear from the docs.

### Secrets and setup

- A human creates a Google OAuth client of the type web application in Google Cloud, with `http://127.0.0.1:4100/drive-connected` as its only return address (4100 is the launcher's port, from `deliver.ts`), and turns on the Drive API. It is separate from the client of the Access Google provider, so that work on Drive cannot break the sign-in.
- While it is in testing, the email addresses of the sign-in list are its test users.
- The client ID, the client secret and the key for sealing are the repository secrets `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and `DRIVE_SEAL_KEY`. **Deliver** sends them as secret bindings in the upload of `cf-infra-relay`. They are never printed. Its return address goes with it as the plain variable `DRIVE_RETURN`, made from the port in `deliver.ts`.

## The messages on `drive`

The state is one JSON line, a newline, and then the bytes of a part of the contents, if there are any. In every line about a file, `…` stands for which one it is: `"shared"`, `"scope"` (the package of the app, or the channel for a shared one), `"files"` (the name of the interface) and `"path"`. The relay takes the user from the connection.

| Line | Answer |
| --- | --- |
| `{"start":{"state":"…"}}` | `200`, `{"address":"…"}`, [above](#the-sign-in-with-drive) |
| `{"connect":{"code":"…"}}` | `200` and the sealed copy |
| `{"check":{}}` | `200` if Google still accepts the copy |
| `{"changes":{"manifest":"…","after":7,"whole":false}}` | `200` and the entries that changed after the change 7, at most 2,000, or all of them if that does not fit. From then on, the relay also sends every change to this launcher |
| `{"put":{"address":"…","size":N}}` and the first part | `202`, or `200` and the receipt when Google has everything |
| `{"put":{"next":"…"}}` and the next part | the same |
| `{"save":{…,"receipt":"…","base":"…"}}` | `200`, `{"revision":"…"}`. `base` is the revision that a shared file has to have |
| `{"remove":{…,"base":"…"}}` | `200`, also if there was no such private file |
| `{"read":{…,"address":"…","length":N}}` | `200` with the first part, from the Google Drive of the keeper |
| `{"read":{"next":"…","length":N}}` | `200` with the next part |
| `{"who":{…,"address":"…","not":[…]}}` | From another launcher that has the contents: `200`, `{"place":"…"}` |
| `{"offer":{…,"address":"…","place":"…","sdp":"…"}}` | From that launcher: `200`, `{"sdp":"…"}` |
| `{"tidy":{}}` | `200`, `{"missing":[…],"more":false}`, [see there](#tidying) |

- **Parts.** A part has at most 4 MiB. Where it goes on is in the header `x-next`, sealed for the user: the relay only takes it back from the same user.
- **In Google Drive**, all contents are in the folder `cf-infra`, each with its address as the name. Two properties say what a file is: `cfInfra`, which is `folder`, `contents` or `manifest`, and `cfInfraAddress`. The folder is made the first time.
- **One folder, also after a race.** Drive cannot look for the folder and make it in one step, so several uploads at the same time, or a search that does not show a folder made a moment ago, can make several. Every upload therefore takes the oldest, by when it was made, and after making one it looks again. One that sees more than one moves up to ten files of the others into the oldest, and puts another one into the bin once it is empty and ten minutes old, when no search can choose it any more. This was seen with the real Drive, when an app wrote eight new files at a time ([#4](https://github.com/gunesis-game/cf-infra/issues/4)), and `test/drive-channel.test.ts` repeats it.
- **The bin.** What is removed goes into the bin of the user's Drive, from which they can take it back for 30 days.

The relay renews the token of Google when it has to, and only calls `www.googleapis.com` and Google's token address. The launcher turns its answers into those of the contract (`src/launcher/drive/drive-requests.ts`):

| What happened | Relay | The app gets |
| --- | --- | --- |
| The connection has no copy, or Google no longer accepts it | `401` | `reason: 'not-allowed'` |
| The copy is of another user than the connection | `403` | `reason: 'not-allowed'` |
| A shared file has another revision | `409` | `reason: 'changed'` |
| The Drive or the manifest is full | `507` | `reason: 'full'` |
| Too many changes on this day, nobody has the contents, Google answered something else or too late (8 seconds), or the relay cannot be reached | `503`, `504`, `502` | `reason: 'unavailable'` |
| Not something that the launcher sends | `400`, `413` | the launcher never sends it |

Nobody can subscribe to `drive`: the relay refuses that, as it refuses a second hub. The limits of every connection stay: 2,000 messages, and one hour (`src/relay/relay.ts`).

## What the contract says

cf-infra-app has it since 0.14.0 ([cf-infra-app#29](https://github.com/gunesis-game/cf-infra-app/issues/29)), and its README and interfaces are what counts. It says nothing of WebRTC, R2, Google or Cloudflare. `UserFiles` takes any file, `SharedUserFiles` is new, and `FileShare` is gone.

`check` of 0.14 refuses every app that was made for an earlier version. So an app is only delivered again after its author has published it with the new contract.

## What it costs

Cloudflare's docs on 2026-12-30. Our ceiling is half of what is included. For one file of 500 MB, in parts of 4 MiB, and of 8 MiB with R2:

| Step | Use | Ceiling |
| --- | --- | --- |
| Save it | 120 messages, which is 6 requests | 16,100 requests a day |
| Its entry in the manifest | Under 10 rows written, and less than 3 KB with the addresses of its parts | 50,000 rows a day, and 2.5 GB. That is half of what the Free plan has a day, and half of the storage that is included |
| Its copy in R2 | 60 writes and 0.5 GB, or nothing if R2 has the contents already | 500,000 writes a month, and 5 GB at a time |
| Tidying and the backup of the manifest | One message for a group of changes, and a few calls to Google. About 6 rows read for each file that the user keeps, so 60,000 for 10,000 files | 2.5 million rows read a day, half of what the Free plan has. Workers Paid includes 25 billion a month |
| Read it over WebRTC | A few messages, whatever the size, and one from every connected launcher that has the file | None that matters |
| Read it from R2 | 60 messages and 60 reads | 5 million reads a month |

All of it is $0 below the ceilings. The space in R2 is the one that is reached first: 10 such files. It is only a copy, so a full R2 makes files less available and loses nothing.

Above the free 10 GB, R2 costs $0.0185 for each GB a month, and nothing stops it but our own code. The space in Google Drive is that of each user, 15 GB for a free account. Google never bills the default tier of its API, and slows it down instead.

Bringing contents to and from Google keeps the relay waiting, which is billed as duration, and parts adapt between 256 KiB and 4 MiB to how quick that is. The real numbers have to be looked at in the first days.

**Rows read were the first number that grew too fast.** Cloudflare counted 26,000 on 2026-12-30, 1.5 million the next day and 16.3 million on 2027-01-01, with 669 files. Tidying looked up each file of the user and read all of them each time, about 450,000 rows in all, up to once a minute. That was $0, and 0.14% of what Workers Paid includes, but over the 5 million a day of the Free plan, and with twice the files it is four times as much. An index now finds the rows of one file directly. How much that saves with the real Cloudflare was not measured yet. Nothing stops the relay at the ceiling for rows read, so this number has to be looked at with the others.

### What the messages cost

From the docs of Cloudflare on 2026-12-17: a received WebSocket message is billed as one twentieth of a request, and the relay counts it that way. It closes at 90% of its limit, about 290,000 messages a day (`src/relay/main.ts`). Waiting for I/O keeps a Durable Object in memory, and that time is billed.

- **Requests:** a part of a file is one message, so a file of 10 MB is at least three, connecting Drive is two, and a launch is a few. A few hundred a day is well below 1% of what the relay allows.
- **Duration:** a few seconds for each part stays far inside the 400,000 GB-s that the plan includes each month.
- **Memory:** the relay is one Durable Object for everyone, and the examples of Cloudflare bill 128 MB. That is why a part may be 4 MiB, not the 16 MiB of other messages.
- **Worker requests:** none more. The sealed copy goes along with the connection that the launcher opens anyway.
- **Google:** the Drive API has no charge.

## What it changes in the rules

The relay answers the channel `drive` itself, which the owner decided on 2026-12-17. It is an exception to these rules in [AGENTS.md](../AGENTS.md):

- The relay looks at the state of a message, only on `drive`. That is needed because the state is the only thing that says what to do. The sealed copy is not in it.
- The relay is the subscriber of a channel, only of `drive`.
- A channel is defined by what is done with it, only `drive`.
- Only the launcher sends to a channel, only to `drive`. Apps get what it does only through the contract.

Its cost is exception 4 there, approved the same day. An app that asks Google itself would keep a token that works without Cloudflare, Access cannot ask for Drive, and domain-wide delegation needs Google Workspace. The secrets go up with the upload of the relay that is already allowed, so `scripts/cost-admission.ts` allows no new call.

The owner approved the manifest and the other rules for Drive on 2026-12-30: exception 2, and "Drive is one thing".

**R2 needs a fifth exception:** one private bucket without an address, bound to `cf-infra-relay`, with the [ceilings](#what-it-costs) above. The owner turns R2 on in the dashboard, which starts a subscription that bills what goes over the free amount. The token `cf-infra` needs the permission for R2.

## Not built

- **R2**, for when nobody who has a shared file is connected. Until then, such a file is listed, and the app gets `unavailable` when it reads it.
- **Rebuilding the manifest** from the backups in Google Drive. They are written.
- **Files that apps saved with `UserFiles` before this** stay in Google Drive under their readable names, and the new Drive does not take them over, because nothing is migrated while this is in development.

## Tried

- **WebRTC between two launchers on one computer**, on Windows, on 2026-12-30: 40 MB in 0.8 seconds, and small files in about 0.2, with the setup messages through our relay and nothing from Google Drive. `test/launcher/shared-user-files.test.ts` does it each time. Both Cloudflare and Google are imitated there.
- **Not tried: saving and reading files with the real relay and Google**, since this version is online.
- **Not tried: two real computers in different networks**, and what the Windows firewall does then. If they cannot connect, the file comes from Google Drive.
- **Not tried: whether the real relay stays quick for everyone** while a large file goes to Google Drive.

### Tested with Google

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

**Seen with the real Drive on 2026-12-18:** Drive's search finds a file the moment it is written, which the contract asks. A probe made a file with properties of its own 50 times, and changed it, with the `drive.file` scope and the same kind of search as the relay. Each time, the first search right after found the new file, and the newest version of the changed one. That does not rule out a lag under other load, so `#folder` still copes with one. The probe and its files were removed afterwards.

**Not tested with Google yet:** uploads in parts, and that Google always gives the SHA-256 of a file, are tested against an imitation of Drive (`test/fake-drive.ts`), written from Google's docs. If Google has none for a file, the launcher that reads it still checks what it got.
