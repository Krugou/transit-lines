# Transit Lines · Linjaverkko

A calm, minimalist metro puzzle. Connect the stations, keep the passengers moving, and don't let any platform overflow.

**Play: https://krugou.github.io/transit-lines/**

- Drag from station to station to draw a line, or tap them one after another.
- Drag a line's end cap to extend it, or back over the last stop to shorten it. Return to the first stop to close a loop.
- Drag a track onto a station to add a stop.
- Tap a line's colour to add or remove trains, or to delete the line.
- Crossing the river takes a tunnel. Trains run faster through tunnels.
- Every week brings a new train and one upgrade of your choice.

Keys: `Space` pause, `1` / `2` speed, `M` sound, `Esc` stop drawing.

English and Finnish. The best score and settings stay in your browser.

## Development

Vite, TypeScript and Canvas, with no engine. Needs Node 24 or later.

```sh
npm install
npm run dev
npm test
npm run build
```

Every push to `main` deploys to GitHub Pages.
