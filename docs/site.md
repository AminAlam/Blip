# The page you can play with

`site/` is Blip's public page: a large Blip running the robot's own firmware, next to the phone app in
its demo mode. A pretend session asks something, Blip says so, and you answer on the phone in the page.
Nothing has to be installed, and nothing you do there leaves your browser.

```bash
make site                 # puts it together in build/site and says what each file weighs
make site SERVE=7441      # and serves it at http://localhost:7441/Blip/, on this computer only
```

It needs Node 20+ and nothing else. It works under any path, so it can live at `/Blip/`.

## What's in it

| File | What |
|---|---|
| `site/index.html`, `site.css`, `site.js` | the page: Blip, the monitor, the slider, the envelope |
| `site/demo/story.js` | the pretend sessions, what they ask and what happens when you answer. It loads inside the phone app, before `app.js` |
| `site/demo/framed.css` | a few fixes to the phone app's looks, for the demo and for the page's phone |
| `site/build.mjs` | puts `build/site` together |
| `site/fonts`, `site/img` | Nunito (a subset, SIL OFL 1.1), and the pictures (`desk.webp` is rendered by `tools/media_robot.py cutout`) |

The rest is taken from the repository at build time: the phone app from `relay/app`, the firmware from
`relay/app/buddy.wasm`, the notices from `THIRD_PARTY_NOTICES.md`, and `docs/media/social.png` (or
`.jpg`) as the link preview, if it's there.

**The phone app is the real one.** `story.js` sets `Blip.showcase`, and `app.js` then starts its demo
and leaves out what a demo can't do: pairing, the service worker, notifications, the passkey lock. The
build also leaves out the app's storage, its pairing code and the QR reader. Both pages carry a
Content-Security-Policy that allows connections to the page's own address only, which is where
`buddy.wasm` comes from.

**Blip is the real firmware too**, fed the same JSON lines the bridge sends. The slider makes a request
look older than it is, and the firmware does the rest.

**When you change something else:**

- `relay/app`: run `make site` and play through one question. The build stops if `relay/app/index.html`
  no longer has the lines it rewrites.
- The firmware: `make wasm`, then `make site`. If the steps of Blip's impatience move, move the
  slider's stops too (`DIAL` in `site/site.js`).
- How long a request waits for a phone: the slider ends at twelve hours (`DIAL` and `MOST` in
  `site/site.js`). It shouldn't promise more than the bridge holds.

## Publishing it

`.github/workflows/site.yml` builds the page on every push to `main` and publishes it to GitHub Pages.
It publishes nothing until the owner of the repository turns Pages on, once:

1. On GitHub, open **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**. There's nothing to save.
3. Open **Actions → site → Run workflow**, or push to `main`.

The page is then at `https://<owner>.github.io/<repository>/`, which for this repository is
`https://aminalam.github.io/Blip/`. Until then each run says *Not published* and ends normally. To take
the page down: **Settings → Pages → Unpublish site**, and disable the workflow under **Actions → site**.

A fork under another name works as it is, except for the links and the preview picture's address
(`PAGE` in `site/build.mjs`), which lead to this repository.
