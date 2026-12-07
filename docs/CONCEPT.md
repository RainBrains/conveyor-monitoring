# Conveyor monitoring: logic and maths

This is the plan for when real sensors exist. The demo site runs the same logic
(`src/monitor.js`) against a simulated belt (`src/sim.js`), so swapping the
simulation for real inputs changes nothing in the logic.

## 1. The hardware this assumes

| Part | What it gives | Assumed for the demo |
| --- | --- | --- |
| Sensor 1 (entry) | One bit: `0` clear, `1` blocked | Through-beam photoelectric sensor across the belt, beam at board height |
| Encoder | A pulse count that rises as the belt moves | 1000 pulses per revolution on a Ø50 mm roller |
| Sensor 2 (exit) | One bit: `0` clear, `1` blocked | Same as sensor 1 |
| Layout | Distance from beam 1 to beam 2 along the belt | 1280 mm |

Change these in `DEFAULTS` at the top of `src/monitor.js` once the real parts
and measurements are known.

## 2. Distance per encoder count

Every measurement is done in encoder counts, not in time. Counts are converted
to millimetres with one constant:

```
mm per count = π × roller diameter / pulses per revolution
             = π × 50 / 1000
             = 0.157 mm
```

If the encoder sits on a motor shaft with a gearbox instead of on a roller,
divide by the gear ratio as well. **Calibrate it:** run a board of known length
through and adjust until the measured length matches. Roller wear and belt slip
both shift this number over time.

Why counts and not time: if the line slows down or stops while a board is under
a beam, a timer would give the wrong length. A count does not change while the
belt is still, so the length stays right at any speed.

## 3. Conveyor speed (from the encoder)

```
speed (mm/s) = (count now − count 0.5 s ago) × mm per count / 0.5
speed (m/min) = speed (mm/s) × 0.06
```

The demo belt runs at 50 mm/s, which is 3.0 m/min. If the count does not change
for 2 seconds, the line is reported as **stopped**. A stop is not a fault: all
the checks below are measured in belt travel, so nothing is flagged while the
belt is still.

## 4. Measuring a board at a sensor

| Sensor reads | Meaning | What the logic does |
| --- | --- | --- |
| `0` | No board | Nothing |
| `0 → 1` (rising edge) | Leading edge reaches the beam | Store the count: `count_lead` |
| `1` | Board is passing | Keep measuring |
| `1 → 0` (falling edge) | Trailing edge leaves the beam | Store the count: `count_trail` |

```
board length (mm) = (count_trail − count_lead) × mm per count
```

### Drilled holes (important for bare PCBs)

A bare board has drilled holes and routed slots. When one passes the beam, light
gets through for a moment and the sensor reads `0` in the middle of the board.
The logic only accepts a falling edge after the beam has stayed clear for
**12 mm of belt travel**. A shorter clear stretch is treated as a hole and
ignored. The signal trace in the demo shows these small gaps on purpose.

Choose this value larger than the biggest hole or slot on any product, and
smaller than the smallest gap between two boards. The demo loads boards 100 mm apart, so
12 mm leaves a wide margin on both sides.

### Only length, not width

One beam across the belt measures the board's length in the direction of
travel. It cannot measure width. For width, add a second sensor that sees across
the belt (a light curtain or a laser distance sensor from the side). The demo
shows length only.

## 5. Matching a board in to a board out

When a board finishes passing sensor 1, it gets the next PCB number and goes
into a list of boards inside the chamber, with:

```
expected count at beam 2 = count_lead at beam 1 + (1280 mm / mm per count)
```

When sensor 2 sees a leading edge, the logic picks the board inside whose
expected count is nearest, within a window of **±80 mm** of belt travel.

When sensor 2 sees the trailing edge, the board's exit length is calculated the
same way as at sensor 1, and compared:

```
difference = length out − length in
```

## 6. Results and flags

| Result | Rule | Shown as |
| --- | --- | --- |
| **Clean** | Matched at beam 2 inside the window, and the difference is within ±3 mm | "PCB 127120 entered and exited cleanly" |
| **Did not exit** | The belt moved past `expected + 80 mm` and beam 2 never saw that board | Orange flag: board is still inside or fell off |
| **Size mismatch** | Matched, but the difference is more than ±3 mm | Orange flag: board skewed, broken, or two boards stacked |
| **Unexpected board** | Beam 2 sees a board with nothing due | Orange flag: board from a previous jam, or a missed entry |
| **Entry blocked** | Beam 1 blocked for more than 700 mm of travel | Orange flag: boards touching or a jam at the entry |
| **Line stopped** | No encoder counts for 2 s | Grey status, not a fault |
| **Running slow** | Speed under 80% of the set speed (3.0 m/min) for 3 s | Orange flag, with the time speed came back |
| **Over time** | Time between the beams over the area's limit (timed chambers only, see below) | Orange flag naming the board |
| **Encoder fault** | A sensor changes while the encoder count has not moved for 0.5 s | Orange flag; boards inside marked "not confirmed", matching paused |
| **Sensor 2 blocked** | Beam 2 blocked longer than any board (700 mm of travel) | Orange flag; boards due there marked "not confirmed", not "did not exit" |
| **Too long** | Sensor 1 measured more than 700 mm: usually two boards touching | Orange flag; PCB numbers after it are off by one |

A board flagged "did not exit" is removed from the list, so the boards behind it
still match correctly.

### Timed chambers and pass-through chambers

What the chamber does varies by area, so the time limit is a setting per area
(`maxDwellS` in `src/monitor.js`):

- **Pass-through** (inspection, marking): leave it empty. A slow belt raises
  "Running slow" only; lengths and matching are unaffected because they are
  measured in counts.
- **Timed process** (wet process, curing, cleaning): set the longest time a
  board may spend between the beams. Each board's time inside is
  `time trailing edge clears beam 2 − time trailing edge clears beam 1`. At
  3.0 m/min over 1280 mm that is 25.6 s. Any board over the limit is named.

### Telling an encoder fault from a stop

A stopped line and a dead encoder both show no counts. The difference: boards
only cross a beam when the belt moves, so a sensor change with no counts means
the belt is moving and the encoder is not counting. Until a board crosses a
beam, a dead encoder looks like a stop.

### What a beam sensor cannot see

Two boards stacked on top of each other, or a board flipped upside down,
measure the same length in and out. No rule here can catch them; that needs a
thickness sensor or a camera.

## 7. Worked example: PCB 127120

| Step | Count | Calculation |
| --- | --- | --- |
| Beam 1 blocked | 40,000 | `count_lead` |
| Beam 1 clear (held 12 mm) | 43,234 | `(43,234 − 40,000) × 0.157 = 508.0 mm` |
| Expected at beam 2 | 48,149 | `40,000 + 1280 / 0.157` |
| Beam 2 blocked | 48,150 | 1 count from expected, inside ±509 counts (±80 mm) |
| Beam 2 clear | 51,384 | `(51,384 − 48,150) × 0.157 = 508.0 mm`, difference 0.0 mm: **clean** |

## 8. Wiring it to real sensors (next step)

1. Read the two sensors and the encoder with a PLC or a microcontroller
   (for example an ESP32 with a hardware pulse counter). Latch the encoder count
   **at the moment each sensor edge happens** (an interrupt), not on a polling
   loop, or the lengths will be off by however far the belt moves between polls.
2. Send each reading as `{ t, s1, s2, count }` to the website (WebSocket or
   MQTT).
3. Feed those readings into `monitor.update()`, exactly as the demo does with
   simulated readings.

## 9. Things to confirm before buying parts

- Distance between the two beams, and where they sit relative to the chamber.
- Smallest and largest board length, and the smallest gap between boards.
- Largest hole or slot that can pass the beam.
- Whether boards can stop inside the chamber on purpose (a process step). If
  they can, the "did not exit" window must allow for that dwell.
- Whether PCB numbers should come from the production system instead of being
  counted here.
