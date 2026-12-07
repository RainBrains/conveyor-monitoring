# Conveyor monitoring: hardware and logic notes

A starting point for the hardware side, not a specification. Sensor choice,
controller, mounting and wiring are yours to decide. What is fixed is what the
software needs to receive (section 2); everything else here is context,
assumptions and suggestions to accept or replace.

**Status:** the dashboard is a demo on simulated data. The logic that will run
on real data (`src/monitor.js`) is written and tested against simulated
signals. Numbers marked *demo value* are placeholders until the real line is
measured (section 12).

## 1. What the system does

Per chamber: a presence sensor at the entry, one at the exit, and an encoder
for conveyor travel. The software numbers each board as it enters, measures its
length in travel, expects it at the exit after a known distance, and checks the
same length came out. Anything else raises a flag: a board that did not come
out, came out a different size or stayed too long, or a sensor or encoder that
stopped working.

## 2. What the software needs from the hardware

This is the interface. If the hardware can deliver it, the logic works
unchanged.

| Input | What it is | Requirement |
| --- | --- | --- |
| S1, S2 | Board present at entry / exit | One bit each; 1 = board present |
| Count | Conveyor travel | Monotonic count while running forward, convertible to mm by one constant |
| Count at each S1 / S2 edge | Position of the board edge | The count at the moment the sensor changed, not at the next poll |
| Heartbeat | Count with no edge | Often enough to see speed and stops; 100 ms works for the demo logic |

### Accuracy budget

In and out lengths must agree within ±3 mm (*demo value*). Each length is two
edges, so what matters is any lag between a sensor edge and the count recorded
for it that differs between edges:

```
edge error = belt speed × uncompensated lag
10 ms polling at 3 m/min (50 mm/s):    up to 0.5 mm per edge
10 ms polling at 10 m/min (167 mm/s):  up to 1.7 mm per edge, 3.3 mm per board
```

Latching the count on the edge (counter capture, interrupt) makes this one
count. A fixed sensor response time is the same on both edges and cancels out
of the length.

### Message shape (suggested)

```json
{ "line": "L3-C1", "seq": 1042, "t": 1765100000.123, "type": "edge", "sensor": 1, "state": 1, "count": 40000 }
{ "line": "L3-C1", "seq": 1043, "t": 1765100000.200, "type": "beat", "count": 40490 }
```

`seq` lets the receiver detect a lost message. Any transport works: each
message becomes one `monitor.update({ t, s1, s2, count })` call. If the count
can wrap or be reset, say how, so the receiver can handle it.

## 3. Suggested architecture

```
  S1, S2, encoder ──► controller ──► broker ──► monitor service ──► dashboard
                      (PLC / MCU)    (LAN)      (runs monitor.js,   (displays only)
                                                 keeps the log)
```

The demo runs the logic in the browser only because there is no server yet.
For live use it belongs on a server on the factory network, so the board log
and flags do not depend on someone having the page open. The public Vercel
demo would stay a demo.

## 4. Things specific to this application

### Thin boards with holes

Bare boards are about 1.6 mm thick (thickness range to confirm) and full of
drilled holes and routed slots.

- A beam across the conveyor at board height is hard to keep on a 1.6 mm edge
  with warp. Sensing through the board (vertical through-beam between rollers
  or through the open centre of an edge-belt conveyor) avoids that. The
  dashboard drawing shows a horizontal beam only because it reads better.
- A through-board beam sees holes as brief gaps. The logic ignores any gap
  shorter than 12 mm of travel (section 6.4), so the hardware does not need to
  filter them, but the gap length must stay well below the spacing between
  boards.
- Where the beam crosses the board widthwise matters: it has to hit every
  product, including the narrowest.

### Encoder and slip

The logic assumes the count follows the boards. An encoder on a driven shaft
keeps counting if boards slip on the rollers; on a roller the boards ride on,
or a measuring wheel, it follows them more closely. Some slip is expected,
which is why the exit check uses a window (section 6.5) rather than an exact
count.

### Speeds and counts

```
at 1000 P/R on a Ø50 mm roller: 0.157 mm per count
3 m/min:  318 counts/s     10 m/min: 1,061 counts/s
32-bit signed count lasts about 337 km of travel (about 78 days nonstop at 3 m/min)
```

### Monitoring only

This system only observes. It is not meant to be part of any safety or
interlock circuit, and it does not stop the line.

## 5. Example parts

For orientation only. These are the parts the demo numbers were based on, not
recommendations over what the site already stocks and supports.

| Function | Demo assumption | Examples |
| --- | --- | --- |
| Presence sensing | Through-beam, small spot, ≤1 ms response | Keyence FS-N40 amplifier with FU-77 fiber pair (1.13 mm optical axis) |
| Travel | Incremental A/B, 1000 P/R on a Ø50 mm roller | Omron E6B2-CWZ6C 1000 P/R (5 to 24 VDC, NPN open collector, 100 kHz) |
| Controller | High-speed counter with capture or interrupt on two inputs, network | The site's standard PLC; or an ESP32 (hardware PCNT counter) for a quick pilot |

## 6. The logic

### 6.1 Distance per count

```
mm per count = π × roller diameter / pulses per revolution   (adjusted for any gear or pulley ratio)
             = π × 50 / 1000 = 0.157 mm   (demo value)
```

Everything is in counts, not time, so a slow or stopped belt does not change a
measured length.

### 6.2 Speed

```
speed (mm/s)  = Δcount over the last 0.5 s × mm per count / 0.5
speed (m/min) = speed (mm/s) × 0.06
```

No counts for 2 s = stopped. A stop is not a fault: every check is in travel.

### 6.3 Length at a sensor

```
length (mm) = (count at falling edge − count at rising edge) × mm per count
```

### 6.4 Holes

A falling edge only counts once the sensor has stayed clear for 12 mm of
travel (*demo value*); shorter gaps are holes or slots.

### 6.5 Matching in to out

```
expected count at S2 = count at S1 rising edge + sensor gap (1280 mm, demo value) / mm per count
```

The S2 leading edge is matched to the board inside whose expected count is
nearest, within ±80 mm of travel. Its exit length is then compared with its
entry length.

### 6.6 Length only

One sensor per end measures length along the direction of travel. Width would
need another sensor across the conveyor.

## 7. Results and flags

| Result | Rule | Meaning |
| --- | --- | --- |
| Clean | Matched inside the window, lengths within ±3 mm | Board went through |
| Did not exit | Travel passed expected + 80 mm with no S2 edge for it | Still inside, or off the rollers |
| Size mismatch | Matched, lengths differ by more than 3 mm | Skewed, broken or stacked |
| Unexpected board | S2 edge with nothing due | Left over from a jam, or a missed entry |
| Too long | S1 blocked for more than 700 mm | Two boards touching, or a jam |
| Line stopped | No counts for 2 s | Status only, not a fault |
| Running slow | Below 80% of set speed for 3 s | Flag, cleared when speed returns |
| Over time | Time between sensors over the area's limit | Timed chambers only |
| Encoder fault | Sensor edge after 0.5 s with no counts | Belt moving, encoder not counting; matching paused |
| Sensor 2 blocked | S2 blocked longer than any board | Dirty or misaligned sensor |
| Not confirmed | Board due while S2 was blocked, or tracking lost | Probably left; check by hand |

- **Timed vs pass-through chambers:** the time limit is a setting per area.
  Empty for pass-through; for a timed process, the longest allowed time between
  the sensors (25.6 s at 3 m/min over 1280 mm in the demo).
- **Encoder fault vs stop:** both show no counts; a sensor edge with no counts
  means the belt is moving. Until a board crosses a sensor, a dead encoder
  looks like a stop.
- **Not detectable with presence sensors:** stacked or flipped boards. They
  measure the same length in and out.

## 8. Settings

In `DEFAULTS` at the top of `src/monitor.js`, one set per chamber.

| Setting | Demo value | Meaning |
| --- | --- | --- |
| `mmPerCount` | 0.157 | Travel per count |
| `sensorGapMm` | 1280 | S1 to S2 along the board path |
| `minGapMm` | 12 | Shortest clear stretch that ends a board |
| `lengthTolMm` | 3 | Allowed in/out length difference |
| `windowMm` | 80 | How early or late a board may reach S2 |
| `maxBoardMm` | 700 | Longest stretch that is still one board |
| `stopAfterS` | 2 | No counts for this long = stopped |
| `setSpeedMmS` | 50 | Normal line speed (3 m/min) |
| `slowRatio`, `slowAfterS` | 0.8, 3 | Slow = below this share of set speed for this long |
| `encoderQuietS` | 0.5 | Sensor edge after this long without counts = encoder fault |
| `maxDwellS` | empty | Time limit between sensors (timed chambers) |
| `firstId` | 127118 | First board number, unless numbers come from the production system |

## 9. Calibration

Three values decide accuracy and are worth calibrating on the line:

- `mmPerCount`: from boards of known length; roller wear and slip drift it.
- `sensorGapMm`: measured along the actual board path.
- `windowMm`: from the spread of real arrival offsets at S2
  (`count at S2 − expected count`), with margin.

`minGapMm` follows from the longest hole or slot, and `lengthTolMm` from the
repeatability seen during calibration.

## 10. Scenarios to commission against

Each demo scenario is a situation the real system should handle. How to stage
them is your call.

| Situation | Expected software response |
| --- | --- |
| Boards of known length, normal running | All clean, lengths close to measured |
| A board removed between S1 and S2 | Did not exit for that board; the following boards still match |
| A board turned or damaged inside | Size mismatch |
| Two boards loaded with no gap | Too long |
| Normal stop with a board inside, then restart | No fault; longer time inside |
| Speed reduced below 80% of set speed | Running slow, then cleared |
| Encoder signal lost while running | Encoder fault at the next sensor edge |
| S2 obstructed | Sensor 2 blocked; boards due marked not confirmed |
| Product with the most holes and slots | No extra boards |

## 11. Worked example: PCB 127120

| Step | Count | Calculation |
| --- | --- | --- |
| S1 rising | 40,000 | |
| S1 falling (held 12 mm) | 43,234 | `(43,234 − 40,000) × 0.157 = 508.0 mm` |
| Expected at S2 | 48,149 | `40,000 + 1280 / 0.157` |
| S2 rising | 48,150 | 1 count from expected, inside ±509 counts (±80 mm) |
| S2 falling | 51,384 | `(51,384 − 48,150) × 0.157 = 508.0 mm`, difference 0.0 mm: clean |

## 12. Open questions

- Conveyor type in each area (roller, edge belt, solid belt), and where
  sensors can physically go.
- Distance between the two sensing points, and the speed range.
- Board length, width and thickness range; smallest gap between boards;
  longest hole or slot along the direction of travel.
- Pass-through or timed process per area, and its time limit.
- Whether boards ever dwell inside on purpose (affects "did not exit").
- Controller platform the site will support, and where the monitor service
  would run.
- Whether board numbers should come from the production system.
