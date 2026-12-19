# Waymark

Plan running and cycling routes on a map and track runs and rides with your phone's GPS. A static, installable web app (PWA): no build step, no account, no server. Routes and runs are stored in the browser you use it in.

## Run it

```bash
python3 -m http.server 5173
```

Then open http://localhost:5173.


## Put it on your phone

GPS and installing both need HTTPS, so host the folder on any static host (GitHub Pages, Netlify, Cloudflare Pages), open the address on your phone and choose **Add to Home Screen**.

## Features

- **Welcome on first open**: pick run or ride and your units, choose how to make your first route (draw, loop, GPX, or just go), see how a run goes, then get one-line tips over the map until the first route exists. Settings → Show intro replays it.
- **Plan:** tap to add points along real paths, drag points to move them, or ask for a loop of a given distance.
- **Run:** distance, time, pace; a heading-up map with spoken turn cues and an off-route alert; pocket mode (black, touch-proof screen); a ghost of your best effort on a saved route; checkpoint tokens with streaks, points and levels.
- **History:** elevation, splits and rests for each run; replay two efforts on the same route side by side; GPX import and export.

## What talks to the internet

- Map: vector tiles and map fonts from `tiles.openfreemap.org` (OpenStreetMap data in the OpenMapTiles format), drawn on the device by MapLibre in the style defined in `mapstyle.js`.
- "Follow paths": each new point sends that leg's start and end coordinates to `routing.openstreetmap.de` (FOSSGIS). Turn the switch off to draw straight lines and skip that lookup.
- Elevation: when you plan, save or open a route or run, points sampled along its line are sent to `api.open-meteo.com` to get ground height. The result is stored with the record, so it is asked once. If that can't be reached, a run falls back to the phone's own GPS altitude.
- Voice notes: the mic on the activity log uses your browser's built-in speech recognition, which on most phones sends the audio to the browser maker's speech service (Google for Chrome, Apple for Safari). Waymark itself never receives or stores audio, only the resulting text.
- MapLibre GL JS (unpkg) and the Barlow typeface (Google Fonts), cached after first load.

Apart from the elevation lookup above, recorded runs stay on the device unless you export a GPX file.

## Files

- `index.html`, `styles.css`, `app.js`: the app.
- `mapstyle.js`: the map's look, light and dark.
- `sw.js`: offline cache (app shell, plus map tiles you've already viewed).
- `manifest.webmanifest`, `icons/`: install metadata.

## Licence

MIT. Fork it, change it, ship your own. See [LICENSE](LICENSE). Map data © OpenStreetMap contributors (ODbL).
