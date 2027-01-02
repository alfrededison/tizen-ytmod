# YT Mod

![YT Mod: Better for kids. Best for you. Ads blocked on the TV, with Screen Time, Math Tube and your own scripts as plugins](docs/screenshots/cover.png)

YouTube's own TV web app (`https://www.youtube.com/tv`) with the [TizenTube](https://github.com/reisxd/TizenTube) userscript injected: ad blocking, SponsorBlock, DeArrow, speed control and the rest of TizenTube's settings. No TizenBrew, and no CDN at runtime.

It also loads **modules** next to TizenTube: the built-in [Screen Time](#screen-time) (viewing limits for children) and [Math Tube](#math-tube) (a sum to solve every few minutes), and [your own scripts](#custom-modules).

It needs Developer Mode with Host PC IP **127.0.0.1**, the same setup as the [TV Installer](https://github.com/alfrededison/tizen-toolbox), which is also the easiest way to put it on the TV. This repo was split out of tizen-toolbox; the app on the TV is the same one (same ID, same data).

## Install

With the TV Installer on the TV: paste `alfrededison/tizen-ytmod` in its browser page, or from a checkout of either repo `npm run push -- --url alfrededison/tizen-ytmod`. The Installer signs the package with your certificate and remembers the source, so later versions are a *Check for updates* away.

If YT Mod was installed from the old address (`alfrededison/tizen-toolbox:ytmod`, up to 0.1.2), install it once from the new one; settings, the PIN and the usage stay.

Or build it yourself (Node 18+):

```sh
npm install
npm run build                                       # -> dist/ytmod-unsigned.wgt (or ytmod.wgt if certs/ is set up)
npm run push -- dist/ytmod-unsigned.wgt             # the Installer re-signs it with your certificate
```

## Using it

Open **YT Mod**. A splash shows for 1.5 s, then YouTube opens with a short "YT Mod: TizenTube x.y.z + Screen Time x.y.z" toast in the corner.

| Splash | Userscript source |
| --- | --- |
| ![YT Mod splash: what will be loaded, a progress bar and the keys](docs/screenshots/splash.png) | ![Userscript source: bundled, latest from npm, or a specific TizenTube version](docs/screenshots/userscript-source.png) |

- **▼ or RED on the splash** opens [*Modules*](#modules).
- **▲ or GREEN on the splash** opens *Userscript source*:
  - **Bundled** (default): the TizenTube build pinned into the package. Works offline and never changes behind your back.
  - **Latest from npm**: the newest `@foxreis/tizentube`, downloaded from the npm registry (tarball, sha512-verified) and cached on the TV.
  - **A specific version**: roll back to a release that worked when a new one breaks. Also cached.
  If npm can't be reached, it falls back to the cached copy, then to the bundled one, and the toast says so.
  - **Open YouTube without restarting the app** (trial, off by default): see [Window mode](#window-mode-trial).
- **If anything fails**, the app shows each step with ✓/✗ and the log instead of a blank screen: OK retries, GREEN opens the userscript source, RED the modules, BACK exits.

  <img src="docs/screenshots/could-not-start.png" width="480" alt="YT Mod could not start: Developer Mode has the wrong host IP; the launch steps and the log are listed below">

TizenTube's own settings live inside YouTube as before (its menu in the YouTube sidebar).

## Modules

**▼ or RED on the splash** lists the modules: scripts injected into YouTube before TizenTube.

- **Screen Time** is built in and on by default. OK on it chooses **Off**, **Bundled** (the copy in the package), **Latest from GitHub** or a specific release; releases are downloaded once and cached, and a failed download falls back to the cache, then to the bundled copy. Screen Time is never dropped because something else went wrong: whatever fails, the bundled copy runs.
- **Math Tube** is built in as well, with the same choices. It asks nothing until a parent sets it up.
- **Add a module…** takes the https address of a `.js` file (see [Custom modules](#custom-modules)).

**Parent PIN** is the last row: one 4-digit PIN for this screen and for the settings of both modules. It can be set and changed here, or inside YouTube in the list behind the YELLOW button (not while Screen Time's lock or break is on screen, nor on a question with Screen Time switched off: there, YELLOW opens that module's own settings). Once there is one, this screen asks for it: otherwise switching a module off would be the way around it. Until then, neither module limits or asks anything.

| Modules | Screen Time version |
| --- | --- |
| ![Modules: Screen Time, Math Tube, a custom module, and Add a module](docs/screenshots/modules.png) | ![Screen Time: off, bundled, latest from GitHub, or a specific release](docs/screenshots/screen-time-version.png) |
| **Parent PIN** | **Add a module** |
| ![Parent PIN pad protecting the modules](docs/screenshots/modules-pin.png) | ![Add a module: a field for the https address of a .js file](docs/screenshots/add-module.png) |

### Screen Time

Limits how long YouTube can be watched. Everything is set up **inside YouTube**: press the **YELLOW** button and choose *Screen Time* from the list, or open YouTube's *Settings* and choose *Screen Time*. It asks for the parent PIN, or to choose one if there is none yet; until then nothing is limited.

| YELLOW | Choosing the PIN |
| --- | --- |
| ![The list behind the YELLOW button: Screen Time, Math Tube, and Parent PIN](docs/screenshots/yellow-list.png) | ![Choose a 4-digit parent PIN](docs/screenshots/choose-pin.png) |
| **Settings** | **Starting a session** |
| ![Screen Time settings: daily limit, viewing session, let the current video finish, eye breaks, add 15 minutes](docs/screenshots/settings.png) | ![Session length: 15, 30, 45 or 60 minutes, or no limit this time](docs/screenshots/session-length.png) |

| Setting | What it does |
| --- | --- |
| Daily limit | 30–180 minutes a day. Usage is counted while YouTube is on screen (browsing included), not while the TV sleeps. |
| Viewing session | Started by a parent at any time, here or from the lock screen: 15/30/45/60 minutes, or *No limit this time* (until YouTube is closed). While it runs, the daily limit and the eye breaks are on hold and nothing is added to today's usage. If the session, or minutes added to it, makes it longer than what is left of today, it asks once more. A session with time left goes on after a restart, but not into a new day: one left unfinished when the TV was off over midnight is dropped. When it is over, the current video may finish (next row), then the screen locks, also after a restart, until a parent adds time, starts or ends a session, or a new day begins. *End the session* goes back to the daily limit. |
| Let the current video finish | When the time is up while a video plays, that video may finish (up to 3/5/10 minutes); the next one does not start. |
| Eye break after / Break length | After 20/30/45 minutes of viewing in a row, a 5 or 10 minute break with a countdown; it ends by itself and the video goes on. |
| Add 15 minutes to today | Raises today's daily limit. Not shown while there is a session, which does not look at that limit. |

What a child sees is drawn with a little alarm clock with a face, whose rim is the time left. A card at the top left of the screen (YouTube's and TizenTube's own toasts are at the top right) says so 5 minutes before the time is up, then counts the last minute down, the last ten seconds as numbers to count along with. The last minute before an eye break is counted down the same way; whichever comes first is shown. While the current video may finish, the card stays and counts what is left of that. The clock is awake, startled, drowsy or asleep as the time goes, and sleeps on the lock screen; on the break screen it rests its eyes next to the countdown.

| 5 minutes before | The last minute | The last ten seconds |
| --- | --- | --- |
| ![Card: Almost time to stop! 5 minutes left](docs/screenshots/card-5-minutes.png) | ![Card: Time is nearly up! 0:44](docs/screenshots/card-last-minute.png) | ![Card: Time is nearly up! 7](docs/screenshots/card-last-seconds.png) |
| **While the video may finish** | **Before an eye break** | |
| ![Card: Time's up! Let's finish this video, 4:57](docs/screenshots/card-finish-video.png) | ![Card: Eye break coming up! 0:31](docs/screenshots/card-eye-break.png) | |

| Lock screen | Eye break |
| --- | --- |
| ![Lock screen: Time's up! with the clock asleep, and more time behind the parent PIN](docs/screenshots/locked.jpg) | ![Eye break screen with a large countdown, 4:34](docs/screenshots/eye-break.jpg) |

<sub>All screenshots here were taken in desktop Chrome (YT Mod 0.3.0, Screen Time 0.3.1 and 0.4.0); behind Screen Time is a drawn stand-in for a video.</sub>

The lock screen stops the video, takes every key and offers **+5 / +15 minutes** and a new session (parent PIN), the settings, and leaving YouTube. Five wrong PINs lock the pad for a minute; all PIN pads, the launcher's too, share one count, and it is saved, so neither switching between them nor restarting YouTube or the TV gives new tries.

When a parent unlocks, the video goes on. When a lock lifts by itself (the limit was used up and a new day begins), the video stays paused until someone plays it.

Things to know:

- **It only limits YT Mod.** Lock the stock YouTube app and the TV's web browser with Samsung's app lock (Settings → Apps → lock, uses the TV's PIN), or a child will simply use those.
- **Forgot the PIN?** Uninstall YT Mod and install it again; that deletes its data, including the PIN and the usage.
- **The TV's clock.** Setting it back gives nothing: today's usage stays. Setting it *forward* to another day starts a new day's allowance, because that looks exactly like a night having passed; if that matters, lock the TV's settings with the TV's own PIN.
- The limits, the PIN (as a salted hash) and the usage are kept in YouTube's storage and in the app's private folder; the newer copy wins, so YouTube's *Reset app* does not clear them.
- The entry in YouTube's Settings hooks into YouTube's internals, like TizenTube's own entry, and can disappear when YouTube changes. The YELLOW button does not depend on it.
- English and Vietnamese, following YouTube's language.

### Math Tube

Stops YouTube every few minutes with a multiple-choice sum. The right answer starts the video again; after a wrong one the right answer is shown for 4 seconds and another sum comes, until one is right. Each further wrong answer in a row takes longer, 8, 16, then 30 seconds, so that working it out is quicker than guessing, unless a guess is lucky (one in four). A parent can ask for more than one right answer each time. Opening YouTube again before a right answer starts the wait over. The other ways out are the parent PIN and leaving YouTube, and the question is still there when YouTube is opened again.

| The question | A wrong answer | Settings |
| --- | --- | --- |
| ![Math time! A sum with four answers to choose from, and a bar showing two of five questions done](docs/screenshots/math-question.png) | ![Not quite! The right answer is marked, another sum is coming](docs/screenshots/math-wrong.png) | ![Math Tube settings: how often questions come, how many, and how hard](docs/screenshots/math-settings.png) |

Set it up inside YouTube, with the same parent PIN: press the **YELLOW** button and choose *Math Tube* from the list, or open YouTube's *Settings* and choose *Math Tube*. (Screen Time 0.3.1 and older, if you picked one of those from GitHub, know no list and open their own settings. They also keep a PIN of their own, and ask for a first one if they have none: the parent PIN, set or changed in the launcher or in the list, does not reach them. Once there is a parent PIN, one changed in such an old version counts only there, and going back to a newer version brings the parent PIN back. So with an old version, set its PIN as well.)

| Setting | What it does |
| --- | --- |
| A question after every | 5/10/15/20/30/45 minutes of YouTube on screen (browsing included), counted from the last right answer. *Off* until you choose. The last minute is counted down in a card at the top left. |
| Questions each time | 1/2/3/5/10 right answers before the video goes on; wrong ones do not count. 1 until you choose. With more than one, a bar above the answers shows how many are done. Opening YouTube again keeps the count; the parent PIN skips all that are left. |
| Difficulty | 1: + − up to 10 · 2: up to 20 · 3: up to 100 · 4: up to 100, and the times tables (× ÷) · 5: + − up to 1000, × ÷ two-digit numbers by one digit. |

Next to Screen Time: no question comes up during an eye break, on the lock screen or while the last video may finish. Time spent on a question counts as viewing time for Screen Time's limits.

### Custom modules

*Add a module…* asks for the full `https://` address of a JavaScript file (a file on GitHub Pages, a raw gist, your own server) and loads it once to check it. Up to 10 modules; each can be switched off or removed.

- The file is downloaded again on every start, so edits arrive without touching the TV. The address must have a certificate the TV can verify (and may not redirect to plain `http`): unlike the TizenTube download, which is checked against the registry's hash, nothing else vouches for this file. The same goes for the releases of the built-in modules on GitHub, so a TV whose root certificates are too old for GitHub keeps the bundled ones. Offline, the last downloaded copy is used; a module that was never downloaded is skipped, and the start toast says so.
- Order: Screen Time, Math Tube, then your modules in list order, then TizenTube. A module runs once `<body>` exists, in YouTube's main frame, on every (re)load. One that throws is reported in a toast and the log; the others still run.
- **A module can do anything in YouTube, including with your Google account.** Only add scripts you wrote or trust, and remember that whoever controls that address controls what runs on your TV.

## How it works

```
YT Mod UI ──POST /api/launch──▶ YT Mod service (127.0.0.1:8094)
   │ exits                          │ checks Developer Mode + resolves the userscript
   ▼                                ▼
                         sdbd: "0 debug TboxYtMod1.YouTube" → DevTools port
                                    │
                         DevTools: Runtime.enable, Page.setBypassCSP,
                                   Page.navigate https://www.youtube.com/tv
                                    │
                         on every YouTube main-frame context: Runtime.evaluate(modules),
                                                                 Runtime.evaluate(userscript)
```

1. The UI registers the remote's media, colour and number keys and turns the screensaver off (app-wide settings that survive the hand-off), then asks the service to start.
2. The service checks Developer Mode and resolves the userscript *while the UI is still on screen*, so setup problems are shown there.
3. The UI exits; the service has sdbd relaunch it in debug mode, finds the DevTools target (trying 127.0.0.1, then the TV's LAN IP), navigates it to YouTube TV and injects the modules and the userscript into every new YouTube main-frame context (reloads included).
4. While YouTube runs, the service asks Screen Time and Math Tube every 5 seconds for their changed state and stores it; each module gets it back on the next launch.
5. When YouTube is closed, DevTools disconnects and the service goes idle until the next launch.

This is the same technique as TizenTube's standalone injector (GPL-3.0), rebuilt on tizen-toolbox's `sdb-core` with a bundled, pinned userscript. The local API only answers the app's own UI (127.0.0.1, no web origins).

### Window mode (trial)

The relaunch in debug mode is why the app opens twice. With *Open YouTube without restarting the app* on, it does not:

1. The service only resolves the scripts and hands them to the UI. Developer Mode is not needed for this (installing the app still needs it).
2. The UI fetches `https://www.youtube.com/tv`, opens a window of its own and writes the page into it, with one script first in `<head>`: it gives the window YouTube's address, then runs the modules and TizenTube.
3. The UI stays behind that window and passes the states of Screen Time and Math Tube to the service as soon as they save them.
4. When YouTube loads itself again, that page comes without the scripts. The UI is told when the page is left (and looks twice a second as well), closes the window and writes a new one at the same address, normally within a second or so.
5. If the window cannot be opened or used, or Screen Time or Math Tube fails to start in it, the window is closed and the app relaunches in debug mode as before; the log says why. Anything that fails after that (one of the two while running, a custom module, TizenTube, which only starts once the page has a `<body>`) is logged and shown in a toast at most, and YouTube stays open.

Things to know:

- **Not tried on a TV yet**, only in desktop Chromium against the real YouTube TV page.
- YouTube keeps the account and TizenTube's settings per way of opening, so expect to sign in and set up TizenTube once more. The parent PIN and what Screen Time and Math Tube keep (limits, used time) carry over.
- With a parent PIN set, the launcher asks for it once before it opens YouTube this way (and again after YouTube's *Reset app*, if that removed the launcher's key), unless the PIN was set in the launcher or in YouTube opened this way. The service hands over the modules' states, which have the PIN's hash in them, and other apps on the TV can call the service too: the key tells the launcher from them. BACK opens YouTube through debug mode instead.
- The page runs with the app's own rights instead of a website's. That goes for custom modules, but also for YouTube's own scripts and whatever they load: they can read files and sites as the app can, and reach the launcher and the app's local API.
- In desktop Chromium, `location.reload()` in such a window makes the browser end the page (navigating to an address works). YouTube's code has such a call for a rare playback error; what a TV does with it is unknown.

The technique is that of [youtube-dummy](https://github.com/no-cover/youtube-dummy) and [UltimatiumTube](https://github.com/advaithavinash/ultimatiumtube).

## Updating Screen Time and Math Tube

- On the TV: ▼/RED → the module → *Latest from GitHub* (or a version).
- In the package: they are built from [`modules/screentime`](modules/screentime) and [`modules/math-tube`](modules/math-tube), each together with [`modules/shared`](modules/shared) (plain ES5, no dependencies), whenever YT Mod is built. `npm run build:screentime` and `npm run build:math-tube` build just the module into `dist/`.
- To publish a release: `npm run bump:screentime -- patch` (or `bump:math-tube`), commit to `main`, then push a `screentime-v<version>` (`math-tube-v<version>`) tag (see [Releasing](#releasing)).

## Updating TizenTube

- On the TV: pick a version in *Userscript source*.
- In the package: bump `@foxreis/tizentube` in `package.json`, `npm install`, rebuild. `prepare.js` copies `dist/userScript.js` into the package at build time.

## Not done yet

- Casting from the phone's YouTube app (TizenTube runs a DIAL server for this; not ported).
- Replacing TizenTube itself with a script from a URL (custom modules load next to it).
- Screen Time: allowed hours (bedtime), limits by number of videos, a viewing log, control from a phone.
- Tizen 3 (2017) TVs: the DevTools client uses `ws@8`, which needs a newer Node than Tizen 3 ships.

## Development

```sh
npm install
npm run build                 # dist/ytmod.wgt, or ytmod-unsigned.wgt without certs/
npm test                      # the launch flow against a fake sdbd / DevTools / npm registry / GitHub, the rules of Screen Time and Math Tube,
                              # the real modules in headless Chrome (skipped without Chrome), and the built
                              # service bundle (skipped before the first build)
npm run build:screentime      # only the Screen Time module -> dist/screentime.js
npm run build:math-tube       # only the Math Tube module -> dist/math-tube.js
```

- `service/` runs on the TV's old Node and `ui/` and `modules/` on its old Chromium: ES5 syntax and APIs only. The service is bundled with ncc and transpiled with Babel, the modules are plain concatenated files, and both builds fail if the result does not parse as ES5.
- The SDB client, the downloader and the build tools come from [tizen-toolbox](https://github.com/alfrededison/tizen-toolbox#shared-packages) as `.tgz` files attached to its `packages-v*` releases; `package.json` names them by address. To move to a newer release, change the tag in the three addresses and run `npm install`.
- Signing uses `certs/author.p12`, `certs/distributor.p12` and `certs/password.txt` (git-ignored), the same files as tizen-toolbox: copy that folder here, or run `npm run cert -- import`. Without them the build is unsigned, which is what the Installer wants anyway.
- `TBOX_SDB_PORT`, `TBOX_DEVAPI_URL`, `TBOX_USERSCRIPT_DIR`, `TBOX_NPM_REGISTRY` and `TBOX_GITHUB_API` point the service at fakes (see `test/`).

## Releasing

From `main`, by pushing a tag that matches a version:

| What | Bump | Tag | Release asset |
| --- | --- | --- | --- |
| YT Mod | `npm run bump:ytmod -- patch` | `v0.1.3` | `ytmod-unsigned.wgt` (marked *Latest*) |
| Screen Time | `npm run bump:screentime -- patch` | `screentime-v0.1.1` | `screentime.js` |
| Math Tube | `npm run bump:math-tube -- patch` | `math-tube-v0.1.1` | `math-tube.js` |

```sh
npm run bump:ytmod -- minor          # updates config.xml, package.json, the service VERSION and package-lock
git commit -am "YT Mod 0.2.0" && git push
git tag v0.2.0 && git push origin v0.2.0
```

The workflow (`.github/workflows/release.yml`) fails if the tag doesn't match the version, runs the tests, builds and publishes the release. YT Mod releases are the repo's *Latest*, so `alfrededison/tizen-ytmod` in the Installer means the app; module releases carry only the module's `.js` file, which YT Mod finds by tag on the TV.

## Tested on

**Samsung The Frame (2022)**. These could only be checked on a real TV, and work there:

- The launch: the DevTools port answers, and `Page.setBypassCSP` and key registration behave as in TizenTube's injector.
- Screen Time: its entry in YouTube's Settings, *Exit YouTube* closing the app from the youtube.com page, the language following the TV, and the alarm clock's look and movement.
- The on-screen keyboard in *Add a module…*.

Math Tube has only been tested in desktop Chrome so far. Other models and Tizen versions have not been tried yet. On a web engine without `element.animate()` the alarm clock is shown still; everything else works the same.

## Credits & license

GPL-3.0-only. Builds on [TizenTube](https://github.com/reisxd/TizenTube) by Reis Can (GPL-3.0), whose userscript it bundles and whose injector it follows, and on [tizen-toolbox](https://github.com/alfrededison/tizen-toolbox). See `NOTICE`.
