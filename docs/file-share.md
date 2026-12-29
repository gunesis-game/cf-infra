# Files straight from one computer to another

**Status: the design was approved by the owner on 2026-12-29, with the [decisions](#decisions-of-the-owner) below, and built the same day, in code and tests ([cf-infra#5](https://github.com/gunesis-game/cf-infra/issues/5)). The contract has it since 0.12.0 ([cf-infra-app#27](https://github.com/gunesis-game/cf-infra-app/issues/27)). The copy on one computer is online since that day. The one between two computers is not uploaded yet, and not tried between [two real computers](#tried).**

The code: `src/launcher/shared-files.ts` (offers and fetches for one app), `src/launcher/file-offers.ts` (what is offered on this computer), `src/launcher/folder-paths.ts` (which paths an app may use), `src/launcher/offered-file.ts` (reads a file and notices changes), `src/launcher/file-copier.ts` (the copy on one computer), `src/launcher/remote-files.ts` (the setup messages between two), `src/launcher/copy-process.ts` and `src/launcher/copy/` (the process that copies over WebRTC), `src/launcher/app/relayed-file-share.ts` (`FileShare` for the apps) and `src/launcher-libraries.ts` (the version of the library). The tests are `test/launcher/shared-files.test.ts` and `test/launcher/file-share.test.ts`.

## The problem

An app can send at most 15 MiB in a message, and every byte goes through the relay. `UserFiles` has only text, only for the same user, and at most 10 MB a file. So an app cannot give a large or binary file to an app on another computer.

## The idea

The file goes straight from one computer to the other, over WebRTC. The relay only passes on the two short messages that set up the connection.

```
app A ── message on a channel of the apps, with the offer ──► app B
launcher B ── WebRTC offer ──► relay ──► launcher A
launcher B ◄── WebRTC answer ── relay ◄── launcher A
launcher A ═══════════ the file, encrypted ═══════════► launcher B
```

1. App A asks its launcher to offer a file from one of its folders, and gets a text that stands for it.
2. App A gives that text to whom it wants, in a message or an answer, on any channel. cf-infra does not look at it.
3. App B decides whether it wants the file, and gives the text to its launcher with the place in its own folder where the file must go.
4. The two launchers connect, and the file is copied. App B learns when it is complete.

Whoever has the text can fetch the file, so app A decides who may have it by whom it gives the text to. The answer to a message goes to its sender only. A message to a group goes to everyone there.

## Two apps on the same computer

It works in the same way for the apps, and the launcher takes a shorter way. The offer has the name of the launcher's own channel, so a launcher that gets its own offer copies the file from one folder to the other itself. That uses no relay, WebRTC, STUN or firewall. The checks are the same: the key, the real paths, the size, and the file whole or not at all. No SHA-256 is needed, because nothing is sent: the launcher checks that the offered file is still the same one, with the same size and time, when the copy is done. The apps still need the relay to give each other the offer, if they do that with a message.

- **An offer** ends when its app withdraws it, or when the process of that app has ended, after `beforeStop`. That also ends the copies that are not done, with `gone`.
- **A file that was just written** has to rest for 50 ms before it is copied. File times on Windows count in steps of up to 16 ms, so a later write could look like the earlier one.
- **Nothing piles up.** The side that gets the file says how far it is, and at most 8 MiB are on their way. After 30 seconds without a sign of the other side, the copy fails. A copy that goes on has no limit.
- **At most 4 files are fetched and 16 sent at a time** on a computer, because each has a process. Others that are fetched wait for their turn.

## What the apps see

Only the contract: an interface `FileShare` with `offer`, `withdraw` and `fetch`. No app learns of WebRTC, addresses or the relay, so another infrastructure can do the same in its own way.

## In the launcher

- **The WebRTC library** is `node-datachannel`, because Node.js has none. It is the first dependency of the launcher. Delivery puts it in the project that every computer installs, with its hash in the lockfile, and not in the first one of the bootstrap script, which has no apps yet. It is native code, about 7 MB, with a package for each system and no install scripts, so our pnpm rules stay as they are. `werift` is all JavaScript, but 19 MB, and was not tried.
- **A process of its own does the copying.** The library reads what strangers on the internet send, and the launcher has the sign-in of the user. The process gets the file and the two setup messages, and never a token. Node's permissions let it use only that file, the network and the library. If it crashes, only the copy fails.
- **Only files in the folders of the app.** The launcher can read more than the app can, so it resolves the real path, links included, and refuses anything outside the folders that this app declared. A path that is outside as it is written is refused before anything is looked up, so an app does not learn which files exist, and cannot make the launcher open a network path.
- **A file arrives whole or not at all.** It is written in `incoming`, a folder of the launcher that no app can use, on the same disk. It is then checked against its size and SHA-256, and moved to its place. What a sudden end left there is removed at the next start.
- **One message each way.** The launchers wait until they know their own addresses, at most three seconds, and send everything at once.

## In the relay

**Nothing changes.** While an app offers something, its launcher is subscribed to a hub channel of its own, with a random name of 128 bits. The offer has that name and a random key for the file. The relay already refuses a second subscriber. The channel stays for five minutes after an offer, so that an app that offers and withdraws all the time does not send more messages.

The launcher can trust who is on the other side: the setup messages have the fingerprints of both certificates, and come over connections that Access opened.

It does need a second exception to the rule that only apps use channels, after `drive`.

## What it costs

From the docs of Cloudflare on 2026-12-29:

| What | Use | Cost |
| --- | --- | --- |
| The relay | Two messages for each file of any size: 0.1 of our 16,100 requests a day | $0 |
| The relay, while something is offered | The connection stays open, as for a subscribed app: about 0.5% of our ceiling for a whole day | $0 |
| The file | Never goes through Cloudflare | $0 |
| STUN, `stun.cloudflare.com`, which tells a computer its public address | A few packets for each file. "Free and unlimited" | $0 |

**Without TURN.** Some networks allow no direct connection, and then only a TURN server that passes everything on helps. Cloudflare's has 1,000 GB free, and bills $0.05 for each GB after that, without a hard stop. That is a new product and can become a cost, so it is not part of this. The app then gets `unavailable`. How often is not known: published figures for WebRTC calls that need TURN are mostly between 20% and 30%, and of doubtful quality. Two computers in the same network normally need neither.

## What users should know

- Both computers must be on, with the app running at the sender.
- The two computers learn each other's IP address, and Cloudflare's STUN server sees both.
- Windows can ask whether Node.js may use the network.

## Tried

On 2026-12-29, with `node-datachannel` 0.33.7 and the launcher's own Node.js 26.15.0 on Windows, between two processes on one computer: 300 MiB in 2.7 seconds, with the same SHA-256 at both ends, and 115 MiB of memory at the receiver. The setup messages were 527 and 528 bytes, without a public address in them. pnpm installed the library with our settings and no scripts. The test was deleted.

The same day, with the built launcher: `test/launcher/file-share.test.ts` runs two launchers on one computer, which connect over WebRTC with the setup messages through our relay. The owner decided that this is enough to build it.

**Not tried:** two real computers, different networks, and what the Windows firewall does when the other side is not on the same computer. If it blocks the connection, the app gets `unavailable`.

## Other ways

| Way | Why not |
| --- | --- |
| Pages of the apps use WebRTC in the browser | Possible today without any change, but both pages must be open, and the app itself has no part in it. Every author would write it again |
| Through the relay, in parts | Every byte would keep the one Durable Object busy, and use its messages and time |
| Through the user's Google Drive | Only for the same user. Sharing would need more permissions at Google |

## Decisions of the owner

Made on 2026-12-29:

1. The launchers may use channels of their own for this, as the second exception after `drive`.
2. The launcher may have `node-datachannel`, its first dependency, which is native code.
3. Some pairs of computers cannot connect, because there is no TURN.
4. The launchers may use Cloudflare's free STUN server.
