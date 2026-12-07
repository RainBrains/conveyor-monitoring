# Conveyor monitoring: hardware and logic notes

This page is a starting point, not a specification. You choose the sensors,
controller, mounting and wiring. Only the I/O interface in section 2 is fixed.
The rest of this page is background and suggestions.

**Status:** the dashboard is a demo with simulated data. The logic for real
data (`src/monitor.js`) is written and has unit tests against simulated
signals. Values marked <span class="tag">demo value</span> are placeholders.
Replace them after you measure the real line (section 12).

## Downloads

Put the four files in one folder. They need Node.js 22.12 or newer.

| File | What it is |
| --- | --- |
| [`monitor.js`](../src/monitor.js) | The logic. One ES module, no dependencies. Your monitor service calls `monitor.update()` once per message |
| [`replay.mjs`](../src/replay.mjs) | Runs a `.jsonl` message log through `monitor.js` and prints each result |
| [`normal.jsonl`](../samples/normal.jsonl) | Sample log in the format of section 2.3. Expected result: 4 boards clean |
| [`stuck.jsonl`](../samples/stuck.jsonl) | Sample log with a fault. Expected result: PCB 127120 did not exit |

```
node replay.mjs normal.jsonl
node replay.mjs my-controller.jsonl --set mmPerCount=0.0785 --set sensorGapMm=1310
```

The second line is the main use: record a log from your own controller in the
same format, set your measured values, and check the results.

Full source: [github.com/RainBrains/conveyor-monitoring](https://github.com/RainBrains/conveyor-monitoring)

## 0. Terms

These names mean the same thing everywhere on this page.

| Term | Meaning |
| --- | --- |
| `S1` | Presence sensor at the chamber entry. Digital input, 1 = board present |
| `S2` | Presence sensor at the chamber exit. Digital input, 1 = board present |
| `ENC` | Incremental encoder on the conveyor. Gives the count |
| count | Total `ENC` pulses since start. Converts to mm of conveyor travel |
| edge | A change of `S1` or `S2`. Rising edge 0 → 1 = leading edge of a board. Falling edge 1 → 0 = trailing edge |
| board | One bare PCB panel. Each board gets an ID, for example PCB 127120 |
| travel | Conveyor movement in mm, calculated from the count |
| window | The allowed difference between expected and actual arrival at `S2`, in mm of travel |
| <span class="tag">demo value</span> | A placeholder value. Measure the real value on the line |

## 1. Overview

Each chamber has `S1`, `S2` and `ENC`. The software works like this:

1. `S1` sees a board enter. The software gives the board the next ID and
   measures its length in travel.
2. The software calculates where `S2` should see the same board.
3. `S2` sees the board exit. The software measures the length again and
   compares it with the entry length.

The result is clean, or a flag. Flags cover these cases: the board did not
exit, the board exited with a different length, the board stayed longer than
the time limit, a sensor is blocked, or `ENC` stopped counting.

## 2. I/O interface

If the hardware delivers this interface, the logic works without changes.

### 2.1 Signals

| Tag | Type | Required behaviour |
| --- | --- | --- |
| `S1` | Digital input | 1 = board present at entry |
| `S2` | Digital input | 1 = board present at exit |
| `ENC` | Pulse input, A/B quadrature | Count increases monotonically while the conveyor runs forward. One constant converts counts to mm |
| Edge count | Captured value | The count at the moment of each `S1` / `S2` edge. Capture it on the edge (latch, interrupt). Do not read it on the next poll |
| Heartbeat | Periodic value | The count with no edge, so the software can calculate speed and detect a stop. A 100 ms period works with the demo logic |

### 2.2 Timing and accuracy budget

The length tolerance is ±3 mm <span class="tag">demo value</span>. Each length
uses two edges. Any latency between an edge and its captured count adds an
error to that edge:

```
edge error = conveyor speed × capture latency

10 ms polling at 3 m/min (50 mm/s):    up to 0.5 mm per edge
10 ms polling at 10 m/min (167 mm/s):  up to 1.7 mm per edge, 3.3 mm per board
```

At 10 m/min, polling error is larger than the tolerance. Hardware capture or an
ISR reduces the error to 1 count (0.157 mm). A fixed sensor response time is
the same on both edges, so it does not change the length. Jitter in the
response time does change it.

### 2.3 Message format (suggested)

The controller sends one JSON payload per edge, and one per heartbeat.

```json
{
  "line": "L3-C1",
  "seq": 1042,
  "t": 1765100000.123,
  "type": "edge",
  "sensor": 1,
  "state": 1,
  "count": 40000
}
```

```json
{ "line": "L3-C1", "seq": 1043, "t": 1765100000.200, "type": "beat", "count": 40490 }
```

| Field | Meaning |
| --- | --- |
| `line` | Chamber ID |
| `seq` | Sequence number. Increases by 1 for each message. A gap means a lost message |
| `t` | Controller timestamp in seconds |
| `type` | `edge` or `beat` (heartbeat) |
| `sensor`, `state` | Which sensor changed (1 or 2), and its new state |
| `count` | Count captured at the edge, or at the heartbeat |

Any transport works. With MQTT, a suggestion: one topic per chamber, for
example `conveyor/L3-C1/io`, with QoS 1. The monitor service converts each
message into one `monitor.update({ t, s1, s2, count })` call. If the count can
roll over or reset, document when and how.

## 3. Architecture

```
  S1, S2, ENC ──► controller ──► MQTT broker ──► monitor service ──► dashboard
                  (PLC / MCU)    (factory LAN)   (runs monitor.js,   (display only)
                                                  stores the log)
```

- The demo runs the logic in the browser because there is no server yet.
- For live use, run the logic on a server on the factory LAN. Then the board
  log and the flags do not depend on an open browser.
- The public Vercel site stays a demo.

## 4. Design notes

### 4.1 Sensing thin boards with holes

Bare boards are about 1.6 mm thick (confirm the range). They have many drilled
holes and routed slots.

- **Beam direction.** A horizontal beam across the conveyor must hit a 1.6 mm
  board edge. Board warp makes this unreliable. A vertical through-beam
  through the board avoids this problem: between two rollers, or through the
  open centre of an edge-belt conveyor. The dashboard drawing shows a
  horizontal beam only because it is easier to see.
- **Holes.** A vertical beam goes through holes, so the sensor gives short
  false 0 pulses. The logic debounces by distance: it ignores any 0 shorter
  than 12 mm of travel (section 6.4). The hardware does not need to filter
  holes. The gap between two boards must be much longer than 12 mm.
- **Position across the conveyor.** The beam must hit every product, including
  the narrowest board.

### 4.2 ENC placement and slip

The logic assumes that `ENC` follows the boards.

- On a driven shaft, `ENC` keeps counting when a board slips.
- On an idler roller under the boards, or a measuring wheel, `ENC` follows the
  boards more closely.
- Some slip is normal. For this reason, the match at `S2` uses a window
  (section 6.5), not an exact count.

### 4.3 Count rates and rollover

```
ENC: 1000 PPR on a Ø50 mm roller → 0.157 mm per count (x1 decoding)

3 m/min  → 318 counts/s
10 m/min → 1,061 counts/s

int32 count: rolls over after about 337 km of travel (about 78 days at 3 m/min)
```

Use a 64-bit count, or reset the count at a planned time and send that event
to the monitor service. With x4 quadrature decoding, divide mm per count by 4
and multiply the rates by 4.

### 4.4 Monitoring only

This system only reads signals. It is not part of any safety circuit or
interlock, and it does not stop the line.

## 5. Example parts

These are only for orientation. The demo values use these parts. Parts that
the site already stocks and supports are a better choice.

| Function | Demo assumption | Example |
| --- | --- | --- |
| `S1`, `S2` | Through-beam, small spot, response ≤ 1 ms | Keyence [FS-N40](https://www.keyence.com/products/sensor/fiber-optic/fs-n40/specs/) amplifier with [FU-77](https://www.keyence.com/products/sensor/fiber-optic/fs-v10/models/fu-77/) fiber pair (1.13 mm optical axis) |
| `ENC` | Incremental A/B, 1000 PPR, on a Ø50 mm roller | Omron [E6B2-CWZ6C](https://www.ia.omron.com/product/family/487/index_spc.html) 1000 P/R (5 to 24 VDC, NPN open collector, 100 kHz) |
| Controller | HSC with capture or interrupt on two inputs, Ethernet or Wi-Fi | The site's standard PLC. For a fast pilot: ESP32 (hardware PCNT counter) |

## 6. Logic

The logic is event-driven. Each message calls `monitor.update()` once.
All positions are counts, not time.

### 6.1 mm per count

```
mm per count = π × roller diameter / PPR
             = π × 50 / 1000 = 0.157 mm        (demo value)
```

Include any gear or pulley ratio between the roller and `ENC`. Because all
positions are counts, a slow or stopped conveyor does not change a measured
length.

### 6.2 Speed

```
speed (mm/s)  = Δcount in the last 0.5 s × mm per count / 0.5
speed (m/min) = speed (mm/s) × 0.06
```

No count change for 2 s = line stopped. A stop is not a fault, because all
checks use travel, not time.

### 6.3 Length at a sensor

```
length (mm) = (count at falling edge − count at rising edge) × mm per count
```

### 6.4 Debounce for holes

A falling edge is valid only after the sensor stays at 0 for 12 mm of travel
<span class="tag">demo value</span>. A shorter 0 is a hole or a slot. The
logic ignores it.

### 6.5 Match at S2

Each board that passes `S1` goes into a FIFO queue with its expected count
at `S2`:

```
expected count at S2 = count at S1 rising edge + sensor gap / mm per count
sensor gap = 1280 mm                             (demo value)
```

At an `S2` rising edge, the logic selects the queued board with the nearest
expected count, inside a window of ±80 mm. At the `S2` falling edge, it
compares the exit length with the entry length.

### 6.6 Length only

One sensor at each end measures length in the direction of travel. To measure
width, add a sensor across the conveyor.

## 7. Results and flags

| Result | Condition | Meaning |
| --- | --- | --- |
| Clean | Match inside the window, and length difference ≤ 3 mm | The board passed |
| Did not exit | Travel passed expected + 80 mm, and `S2` saw no edge for this board | The board is still inside, or fell off the rollers |
| Size mismatch | Match, but length difference > 3 mm | The board turned, broke, or is stacked |
| Unexpected board | `S2` rising edge with no board expected | A board left from a jam, or a missed entry |
| Too long | `S1` = 1 for more than 700 mm of travel | Two boards touching, or a jam |
| Line stopped | No count change for 2 s | Status only, not a fault |
| Running slow | Speed < 80% of set speed for 3 s | Flag. Clears when the speed returns |
| Over time | Time between `S1` and `S2` > the area limit | Only for timed chambers |
| Encoder fault | An edge after 0.5 s with no count change | The conveyor moves but `ENC` does not count. Matching stops |
| Sensor 2 blocked | `S2` = 1 for longer than any board | Dirty or misaligned sensor |
| Not confirmed | A board was expected while `S2` was blocked, or tracking was lost | The board probably exited. Check by hand |

- **Timed and pass-through chambers.** The time limit is a setting for each
  area. For a pass-through chamber, leave it empty. For a timed process, set
  the maximum time between `S1` and `S2`. In the demo this time is 25.6 s
  (1280 mm at 3 m/min).
- **Encoder fault or stop.** Both have no count change. An edge without a
  count change means the conveyor is moving and `ENC` is not counting. Before
  the next edge, a dead `ENC` looks like a stop.
- **Not detectable.** Stacked or flipped boards have the same length at entry
  and exit. Presence sensors cannot detect them.

## 8. Configuration

The constants are in `DEFAULTS` at the top of `src/monitor.js`. Each chamber
has its own set.

| Constant | Demo value | Meaning |
| --- | --- | --- |
| `mmPerCount` | 0.157 | Travel per count |
| `sensorGapMm` | 1280 | `S1` to `S2` along the board path |
| `minGapMm` | 12 | Debounce distance: shortest 0 that ends a board |
| `lengthTolMm` | 3 | Maximum length difference, entry vs exit |
| `windowMm` | 80 | Maximum early or late arrival at `S2` |
| `maxBoardMm` | 700 | Longest `S1` = 1 stretch that is still one board |
| `stopAfterS` | 2 | No count change for this time = stopped |
| `setSpeedMmS` | 50 | Normal line speed (3 m/min) |
| `slowRatio`, `slowAfterS` | 0.8, 3 | Slow = below this ratio of set speed for this time |
| `encoderQuietS` | 0.5 | Edge after this time with no count change = encoder fault |
| `maxDwellS` | empty | Time limit between `S1` and `S2`, for timed chambers |
| `firstId` | 127118 | First board ID. Or take IDs from the production system |

## 9. Calibration

These three constants control the accuracy. Calibrate them on the line:

| Constant | How |
| --- | --- |
| `mmPerCount` | Run boards of known length. Roller wear and slip change this value over time |
| `sensorGapMm` | Measure along the real board path |
| `windowMm` | Record the arrival offsets at `S2` (`count at S2 − expected count`). Add a margin |

`minGapMm` depends on the longest hole or slot. `lengthTolMm` depends on the
repeatability that you see during calibration.

## 10. Test cases

Each demo scenario is a test case for the real system. You decide how to set
up each test.

| Test case | Expected result |
| --- | --- |
| Boards of known length, normal run | All clean. Lengths close to the measured lengths |
| One board removed between `S1` and `S2` | Did not exit for that board. The next boards still match |
| One board turned or damaged inside | Size mismatch |
| Two boards loaded with no gap | Too long |
| Normal stop with a board inside, then restart | No fault. Longer time inside |
| Speed below 80% of set speed | Running slow, then cleared |
| `ENC` signal lost during a run | Encoder fault at the next edge |
| `S2` covered | Sensor 2 blocked. Expected boards are not confirmed |
| Product with the most holes and slots | No extra boards |

## 11. Worked example: PCB 127120

| Step | Count | Calculation |
| --- | --- | --- |
| `S1` rising edge | 40,000 | |
| `S1` falling edge (after 12 mm debounce) | 43,234 | `(43,234 − 40,000) × 0.157 = 508.0 mm` |
| Expected at `S2` | 48,149 | `40,000 + 1280 / 0.157` |
| `S2` rising edge | 48,150 | 1 count from expected. Inside ±509 counts (±80 mm) |
| `S2` falling edge | 51,384 | `(51,384 − 48,150) × 0.157 = 508.0 mm`. Difference 0.0 mm: clean |

## 12. Open questions

- Conveyor type in each area: roller, edge belt or solid belt. Where can the
  sensors go?
- Distance between the two sensor positions. Speed range of the line.
- Board length, width and thickness range. Smallest gap between boards.
  Longest hole or slot in the direction of travel.
- Is each chamber pass-through or a timed process? What is the time limit?
- Do boards ever stop inside the chamber on purpose? This changes the "did
  not exit" rule.
- Which controller platform will the site support? Where will the monitor
  service run?
- Should board IDs come from the production system?
