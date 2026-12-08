# Conveyor monitoring (demo)

A test dashboard for tracking bare PCBs through a chamber with two beam sensors
and an encoder. **No sensors are connected yet:** everything runs on simulated
sample data, using the same logic that will later read the real sensors.

- `src/monitor.js`: the real logic. Takes `{ t, s1, s2, count }` readings and
  returns events (board entered, clean, did not exit, size mismatch, line
  stopped). Keep this when real sensors arrive.
- `src/sim.js`: the sample data. A simulated belt with four boards per run, loaded 100 mm apart, and eight scenarios.
  Delete once real readings arrive.
- `src/scene.js`: the isometric conveyor drawing, on the Hairline kernel
  (`vendor/hairline`, MIT, by Lucas Marques, unchanged).
- `src/i18n.js`: every piece of page text in English and Thai.
- `src/app.js`: the page: demo bar, flags, readouts, board log, signal trace.
- `docs/CONCEPT.md`: hardware and logic notes: what the software needs from
  the hardware, application-specific considerations, example parts, the
  logic, settings, calibration, commissioning scenarios and open questions. The site's "Hardware and logic" tab (`#hardware`) shows this
  same file.
- `src/placards.js`: the three explainer placards above the drawing (Explain
  switch in the orange bar), with live text in English and Thai.
- `vendor/motion`: Motion v11.18.2 (MIT, unchanged), moves the placards.
- `vendor/marked`: markdown renderer for that tab (MIT, v15.0.12; only the source-map comment removed).

## Run it

It is a static site with no build step. ES modules need a local server:

```
python3 -m http.server 8000
# open http://localhost:8000
```

Or deploy the folder as-is to Vercel or any static host.

Open a scenario directly with `?scenario=normal`, `stuck`, `skew`, `touch`, `stop`, `slow`, `encoder` or `blocked`, and set the playback speed with `&speed=1`, `2`, `4` or `8` (1 is real time, 3 m/min). Add `&lang=th` for Thai; the EN / ไทย switch at the top right does the same.

## Sample logs and replay

`samples/normal.jsonl` and `samples/stuck.jsonl` are the simulator's signals as
controller messages (format in `docs/CONCEPT.md`, section 2.3). Regenerate them
with `node tools/make-samples.mjs`. Run a log, or one recorded from a real
controller, through the logic:

```
node src/replay.mjs samples/normal.jsonl
node src/replay.mjs my-controller.jsonl --set mmPerCount=0.0785
```

## Tests

```
node --test
```
