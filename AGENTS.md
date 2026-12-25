# Agent instructions

## Shipping

- **Always push all completed changes directly to `main`.** No feature branches or pull requests unless the user asks for one.
- **Changes must build cleanly before you push.** Run `npm test && npm run build` and fix every failure first.
- **Every push to `main` deploys automatically to GitHub Pages** through `.github/workflows/deploy.yml`. After pushing, confirm that the run succeeded (`gh run watch --exit-status`) and that the live site loads. If the deploy fails, fixing it is part of the change.
- Never commit `dist/` or `node_modules/`; the workflow builds the site.

## Layout

- `src/game.ts`: the simulation (stations, lines, trains, passengers, upgrades). Pure, no DOM. Covered by `tests/`.
- `src/geometry.ts`: 45-degree track routing, path sampling and the river.
- `src/render.ts`: canvas drawing and the camera. `src/input.ts`: pointer editing of lines.
- `src/main.ts`: game loop, HUD, dialogs and hints. `src/audio.ts`: Web Audio sounds. `src/store.ts`: `localStorage`.
- `src/i18n.ts`: all English and Finnish text.

## Rules to keep

- Every user-facing string, including ARIA labels, goes in `src/i18n.ts` in both languages.
- Difficulty constants sit at the top of `src/game.ts`. The bot in `tests/` guards the balance; run it after changing them.
- Keep Vite's `base: './'`; the site is served from a subpath.
- No game engine or UI framework. Runtime dependencies are limited to the bundled font.
- Local imports use the `.ts` extension so that Node can run the tests without a build step.
