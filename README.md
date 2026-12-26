# Inkling

A mobile-first drawing and guessing game for friends. One player draws, everyone else races to guess. No sign-up: create a room, share the link, play.

**Play:** https://santerijps.github.io/inkling/

## Hosting

- **Game server:** a Bun WebSocket server hosted on [Render](https://render.com) as a free Docker web service (see `Dockerfile` and `render.yaml`). Render redeploys it on every push to `main`. Free services sleep after 15 minutes without players, so the first game after a quiet spell can take up to a minute to connect.
- **Website:** the static client is hosted on GitHub Pages, built and published by `.github/workflows/pages.yml` on every push to `main`. It connects to the Render server through the `SERVER_URL` repository variable.

## Develop

```powershell
bun install
bun run dev        # http://localhost:3000 (serves the client and the game server)
```

| Command                             | What it does                                   |
| ----------------------------------- | ---------------------------------------------- |
| `bun run dev`                       | Server with hot reload, also serves the client |
| `bun test`                          | Unit tests                                     |
| `bun run typecheck`                 | `bun check`                                    |
| `bun run fmt` / `bun run fmt:check` | `bun fmt`                                      |
| `bun run ci`                        | Format check, type check and tests             |
| `bun run build`                     | Static client in `dist/` (for GitHub Pages)    |

The scripts are deliberately not called `check` or `format`: Bun would run a script with that name instead of its built-in tool.

## Layout

- `shared/protocol.ts`: message types and validation shared by client and server.
- `server/game.ts`: one room's rules (turns, words, hints, scoring, reconnects). Tested in `server/game.test.ts`.
- `server/words.ts`: the built-in word lists (about 360 words), each split into easy, medium and hard. Each turn the drawer picks from one word of each difficulty; medium words score ×1.25 and hard words ×1.5, for the guessers and the drawer.
- `server/index.ts`: Bun HTTP + WebSocket server. Each socket belongs to one player in one room.
- `client/`: plain TypeScript, HTML and CSS. `canvas.ts` draws and handles pointer and keyboard input; `net.ts` reconnects by itself.

## Deploy

**Server on Render (free):** push to GitHub, then in Render choose **New → Blueprint** and pick this repo. `render.yaml` sets up a free Docker web service with a `/health` check. Free services sleep after 15 minutes without traffic and take about a minute to wake.

The Render service also serves the game itself, so its URL is playable on its own.

**Client on GitHub Pages (optional):** in the repo's **Settings → Pages**, set the source to **GitHub Actions**. Add a repository variable `SERVER_URL` (Settings → Secrets and variables → Actions → Variables) with the Render URL. Each push to `main` runs the checks and publishes `dist/`. Optionally set `ALLOWED_ORIGINS` on Render to your Pages address.

## Accessibility (WCAG 2.2 AA target)

- Everything works with a keyboard, including drawing: focus the canvas, use the arrow keys to move the pen (Shift for small steps), and Space or Enter to put it down or lift it. Colours, sizes and tools are radio groups (arrow keys move between options).
- The drawer can skip their turn, so nobody has to draw to keep playing.
- Chat and guesses are a live log; hints, time warnings and screen changes are announced. The hint has a spoken form ("7 letters: blank, i, blank…").
- Focus moves to the heading when the screen changes; the word choice is a modal dialog.
- Colours meet 4.5:1 for text and 3:1 for controls; targets are at least 38×44 px; layouts reflow down to 320 px wide and respect reduced motion and forced colours.
- Game timers are real-time game events (an allowed exception); the host can set up to 240 seconds to draw.

## Search engines and AI assistants

`client/index.html` holds the title, description, structured data and a summary for visitors without JavaScript.
`public/` holds `robots.txt`, `sitemap.xml` and `llms.txt`, which the build copies into `dist/`. Update them
when what the app does changes. Crawlers read `robots.txt` only at the root of a domain, so on
`santerijps.github.io/<project>/` it has no effect.
