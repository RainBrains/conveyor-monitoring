# Conveyor monitoring: hardware and logic guide

This guide is for the person who will build the real system: choose and mount
the sensors, wire the controller, and commission it on the line. It is also the
reference for how the logic decides that a board went through cleanly.

**Status:** demo only. The dashboard runs on simulated sample data. The logic
that will run on real data (`src/monitor.js`) is finished and tested; the
hardware, the controller firmware and the live data link are not built yet.

Every number marked *demo value* below is a placeholder. Section 14 lists what
to measure on the real line before buying parts.

## 1. What the system does

Each chamber gets two beam sensors and one encoder:

- **Sensor 1** at the entry sees each board go in and measures its length.
- **The encoder** measures how far the conveyor has moved, so lengths and
  positions are in millimetres of travel, not seconds.
- **Sensor 2** at the exit sees each board come out and measures it again.

The logic numbers each board as it enters (PCB 127118, 127119, ...), expects it
at the exit after a known distance of travel, and checks that the same length
came out. Anything else raises a flag on the dashboard: a board that did not
come out, came out a different size, stayed too long, or a sensor or encoder
that has stopped working.

## 2. System overview

```
  Sensor 1 ──┐
  Sensor 2 ──┼──►  Controller  ──►  Message broker  ──►  Monitor service  ──►  Dashboard
  Encoder  ──┘    (PLC or ESP32)     (factory LAN)       (runs monitor.js,     (this page,
                                                          keeps the log)        any browser)
```

| Block | Job | Notes |
| --- | --- | --- |
| Sensors and encoder | Produce two on/off signals and a pulse train | 24 VDC industrial parts (section 3) |
| Controller | Counts encoder pulses, latches the count at every sensor edge, sends messages | Must latch in hardware or an interrupt, never by polling (section 6) |
| Message broker | Passes messages from the controller to the monitor service | MQTT (for example Mosquitto) on a PC or server on the factory network |
| Monitor service | Runs `monitor.js` on every message, stores boards and flags | Runs on the same server, so records survive when no browser is open |
| Dashboard | Shows the live state, board log and flags | This page; it only displays, it does not decide |

**Why the logic should not run in the browser:** if it did, closing the page
would lose the board log and nobody would be told about a fault overnight. The
demo runs it in the browser only because there is no server yet.

**Network:** the live data stays on the factory network. The public demo on
Vercel should stay a demo; the live dashboard should be served from the
factory server, not exposed to the internet.

## 3. Parts list (per chamber)

| Part | Qty | What it must do | Example (check the datasheet) |
| --- | --- | --- | --- |
| Beam sensor (entry and exit) | 2 | On/off output, response time 1 ms or faster, small beam spot so the edge is sharp | Fiber amplifier with a through-beam fiber pair, for example Keyence FS-N40 series amplifier with FU-77 fibers (1.13 mm optical axis) |
| Rotary encoder | 1 | Incremental, A and B phases, 24 VDC, NPN or PNP to suit the controller | Omron E6B2-CWZ6C 1000 P/R: 5 to 24 VDC, NPN open collector, 100 kHz max |
| Encoder mounting | 1 | Couple the encoder to a roller shaft, or a spring-loaded measuring wheel on the belt | Flexible shaft coupling and bracket (sold separately from the encoder) |
| Controller | 1 | High-speed counter input, two interrupt or latch inputs, network | Option A: the compact PLC brand the FA department already maintains. Option B: ESP32 with its hardware pulse counter (PCNT) |
| Input interface (ESP32 only) | 1 | Isolate 24 V signals from the 3.3 V board | 4-channel optocoupler module (for example PC817 based) |
| Power supply | 1 | 24 VDC, DIN rail | 24 V, 1 A or more is plenty for this load |
| Enclosure, terminals, cable | 1 set | IP54 or better near wet process; shielded twisted-pair cable for the encoder | |
| Server (shared by all chambers) | 1 | Runs the broker and the monitor service | Any small always-on PC or VM on the factory network |

**PLC or ESP32?** Pick the PLC if the FA department will maintain this: they
already have the tools, spares and skills, and it survives the factory
environment. The ESP32 is cheaper and quicker for a pilot on one chamber.

## 4. Where everything goes

```
  Side view (boards travel left to right)

        entry belt          chamber                         exit belt
   ─────────────────┬──────────────────────────────────┬─────────────────
        ▼ S1        │   ◯    ◯    ◯   (E)   ◯    ◯    ◯ │        ▼ S2
                    │                                  │
        │◄─────────────────── 1280 mm (demo value) ──────────────►│
```

| Item | Demo value | On the real line |
| --- | --- | --- |
| Sensor 1 | 60 mm before the chamber entry | Close to the chamber, where every board is already flat and guided |
| Sensor 2 | 60 mm after the chamber exit | Close to the chamber, before anything that could lift or turn the board |
| Beam 1 to beam 2 | 1280 mm | Measure along the board path to ±1 mm; it is a setting (`sensorGapMm`) |
| Encoder | On roller 3 inside the chamber | On a roller that the boards ride on, or a measuring wheel on the belt |

### Point the beam through the board, not across the belt

A beam shining sideways across the conveyor would have to hit the edge of a
1.6 mm board, which is not practical: boards warp and conveyors are not flat to
that accuracy. Mount each beam **vertically**: emitter below, receiver above
(or the other way round), shining down through the path of the board.

- **Roller or edge-belt conveyor:** shine through the gap between two rollers,
  or through the open centre between the two edge belts.
- **Solid flat belt:** a vertical through-beam cannot pass the belt. Put the
  sensor in the gap where the belt meets the chamber, or use a diffuse
  sensor looking down (less reliable on dark or shiny boards: test it first).
- **Across the belt:** place the beam where every product passes, a short way
  in from the fixed guide rail and inside the narrowest board's width.

The dashboard drawing shows the beams across the belt only because that reads
clearly in a picture.

### Drilled holes will flicker the beam

A vertical beam passes straight through drilled holes and routed slots, so the
sensor briefly reads "clear" in the middle of a board. This is expected; the
logic filters it out (section 7.4). Set the amplifier threshold so a partly
covered beam still counts as "blocked".

### Encoder mounting

- Mount it where the **boards** move, not on the motor: a motor shaft keeps
  turning when the belt or rollers slip.
- Boards can slip on rollers a little. That is why the exit check uses a window
  (section 7.5) instead of an exact count.
- No load on the encoder shaft beyond what the datasheet allows; use the
  flexible coupling.

## 5. Wiring

| Signal | From | To | Notes |
| --- | --- | --- | --- |
| +24 V, 0 V | Power supply | Sensors, encoder, controller inputs | One 0 V reference for everything |
| S1 output | Sensor 1 amplifier | Controller input with interrupt or latch | Set the output so ON = beam blocked |
| S2 output | Sensor 2 amplifier | Controller input with interrupt or latch | Same setting as S1 |
| Encoder A | Encoder | High-speed counter input A | Shielded twisted pair |
| Encoder B | Encoder | High-speed counter input B | Lets the controller count backwards if the belt reverses |
| Encoder shield | Encoder cable | Ground at the controller end only | Avoids ground loops |

- **NPN or PNP:** match the sensor outputs to the controller's input type.
  NPN outputs need sinking inputs, PNP outputs need sourcing inputs.
- **ESP32:** never connect 24 V signals directly. Each signal goes through an
  optocoupler to a 3.3 V GPIO. At the demo speed the encoder only produces
  about 318 pulses per second, well within a common optocoupler's speed.
- Keep the encoder cable away from motor and heater power cables.

## 6. What the controller must do

### 6.1 Count the encoder in hardware

Use the PLC's high-speed counter, or the ESP32's PCNT unit with quadrature
decoding. The count only ever goes up while the conveyor runs forward.

```
pulses per second = speed (mm/s) / mm per count
at 3 m/min:  50 / 0.157 = 318 Hz
at 10 m/min: 167 / 0.157 = 1,061 Hz
```

Keep a running total of at least 32 bits. The ESP32 PCNT counter is 16-bit in
hardware, so extend it in software (its accumulator option or an overflow
watch point). A signed 32-bit count at 0.157 mm per count lasts about 337 km of
travel, about 78 days nonstop at 3 m/min, so either use 64 bits or reset the
count at a planned time and tell the monitor service.

### 6.2 Latch the count at every sensor edge

When S1 or S2 changes, read the counter **at that moment** (an interrupt on
the ESP32, a latch or interrupt input on the PLC). Do not poll in a loop:

```
error per edge = belt speed × time between polls
10 ms polling at 3 m/min:  50 mm/s × 0.010 s = 0.5 mm
10 ms polling at 10 m/min: 167 mm/s × 0.010 s = 1.7 mm per edge, up to 3.3 mm per board
```

That is more than the ±3 mm tolerance. A latched count is exact to one count
(0.157 mm). Sensor response time adds a tiny, equal delay to both edges, so it
cancels out of the length: 250 µs at 50 mm/s is 0.0125 mm.

### 6.3 Send messages

One message per sensor edge, plus a heartbeat every 100 ms so the monitor sees
speed and stops even when no board is passing.

```json
{ "line": "L3-C1", "seq": 1042, "t": 1765100000.123, "type": "edge", "sensor": 1, "state": 1, "count": 40000 }
{ "line": "L3-C1", "seq": 1043, "t": 1765100000.200, "type": "beat", "count": 40490 }
```

| Field | Meaning |
| --- | --- |
| `line` | Which chamber this is |
| `seq` | Rises by 1 per message; a gap means a lost message |
| `t` | Controller time in seconds |
| `type` | `edge` for a sensor change, `beat` for the heartbeat |
| `sensor`, `state` | Which sensor changed, and its new state (1 = blocked) |
| `count` | The encoder count latched at that moment |

The monitor service keeps the latest state of both sensors and calls
`monitor.update({ t, s1, s2, count })` once per message: exactly what the demo
does with simulated readings.

## 7. The maths

### 7.1 Distance per encoder count

```
mm per count = π × roller diameter / pulses per revolution
             = π × 50 / 1000
             = 0.157 mm
```

If the encoder is on a shaft with a gearbox or pulley ratio, divide by that
ratio too. Calibrate it on the line (section 10): roller wear and slip shift it
over time.

Everything is measured in counts, not time. If the line slows down or stops
while a board is under a beam, a timer would give the wrong length; a count
does not change while the belt is still.

### 7.2 Conveyor speed

```
speed (mm/s)  = (count now − count 0.5 s ago) × mm per count / 0.5
speed (m/min) = speed (mm/s) × 0.06
```

The demo runs at 50 mm/s (3.0 m/min). No counts for 2 s means the line is
**stopped**. A stop is not a fault: every check below is in belt travel, so
nothing is flagged while the belt is still.

### 7.3 Measuring a board at a sensor

| Sensor reads | Meaning | What the logic does |
| --- | --- | --- |
| `0` | No board | Nothing |
| `0 → 1` | Leading edge reaches the beam | Store the count: `count_lead` |
| `1` | Board is passing | Keep measuring |
| `1 → 0` | Trailing edge leaves the beam | Store the count: `count_trail` |

```
board length (mm) = (count_trail − count_lead) × mm per count
```

### 7.4 Drilled holes

A falling edge only counts once the beam has stayed clear for **12 mm of belt
travel**. A shorter clear stretch is a hole or slot and is ignored. Choose this
value larger than the longest hole or slot along the direction of travel on any
product, and smaller than the smallest gap between two boards. The demo loads
boards 100 mm apart, so 12 mm leaves a wide margin on both sides.

### 7.5 Matching a board in to a board out

When a board finishes passing sensor 1, it gets the next PCB number and joins
the list of boards inside, with:

```
expected count at beam 2 = count_lead at beam 1 + (1280 mm / mm per count)
```

When sensor 2 sees a leading edge, the logic picks the board inside whose
expected count is nearest, within **±80 mm** of travel. When the trailing edge
passes, the exit length is measured the same way and compared:

```
difference = length out − length in
```

### 7.6 Only length, not width

One beam measures length along the direction of travel. It cannot measure
width. For width, add a sensor that sees across the belt, such as a light
curtain or a laser distance sensor from the side.

## 8. Results and flags

| Result | Rule | Shown as |
| --- | --- | --- |
| **Clean** | Matched inside the window, and the difference is within ±3 mm | "PCB 127120 entered and exited cleanly" |
| **Did not exit** | The belt moved past `expected + 80 mm` and beam 2 never saw that board | Orange flag: still inside, or fell off the rollers |
| **Size mismatch** | Matched, but the difference is more than ±3 mm | Orange flag: skewed, broken or stacked board |
| **Unexpected board** | Beam 2 sees a board with nothing due | Orange flag: left over from a jam, or a missed entry |
| **Too long** | Sensor 1 measured more than 700 mm: usually two boards touching | Orange flag; PCB numbers after it are off by one |
| **Line stopped** | No encoder counts for 2 s | Grey status, not a fault |
| **Running slow** | Speed under 80% of the set speed for 3 s | Orange flag, with the time speed came back |
| **Over time** | Time between the beams over the area's limit (timed chambers only) | Orange flag naming the board |
| **Encoder fault** | A sensor changes while the encoder count has not moved for 0.5 s | Orange flag; boards inside marked "not confirmed", matching paused |
| **Sensor 2 blocked** | Beam 2 blocked longer than any board | Orange flag; boards due there marked "not confirmed" |
| **Not confirmed** | A board was due while beam 2 was already blocked, or tracking was lost | The board probably left; confirm by hand |

A board flagged "did not exit" is removed from the list, so the boards behind it
still match correctly.

### Timed chambers and pass-through chambers

What the chamber does varies by area, so the time limit is a setting per area
(`maxDwellS`):

- **Pass-through** (inspection, marking): leave it empty. A slow belt raises
  "Running slow" only; lengths and matching are unaffected.
- **Timed process** (wet process, curing, cleaning): set the longest time a
  board may spend between the beams. Time inside is
  `time trailing edge clears beam 2 − time trailing edge clears beam 1`. At
  3.0 m/min over 1280 mm that is 25.6 s.

### Telling an encoder fault from a stop

Both show no counts. Boards only cross a beam when the belt moves, so a sensor
change with no counts means the belt is moving and the encoder is not counting.
Until a board crosses a beam, a dead encoder looks like a stop.

### What a beam sensor cannot see

Two boards stacked on top of each other, or a board flipped upside down,
measure the same length in and out. Catching those needs a thickness sensor or
a camera.

## 9. Settings

All in `DEFAULTS` at the top of `src/monitor.js`, one set per chamber.

| Setting | Demo value | Meaning | How to choose it |
| --- | --- | --- | --- |
| `mmPerCount` | 0.157 | Belt travel per encoder count | π × roller Ø / pulses per rev, then calibrate (section 10) |
| `sensorGapMm` | 1280 | Beam 1 to beam 2 along the board path | Measure on the line |
| `minGapMm` | 12 | Shortest clear stretch that ends a board | Longer than the longest hole or slot, shorter than the smallest gap between boards |
| `lengthTolMm` | 3 | Allowed difference, length in vs out | About 10 × `mmPerCount`, and above what calibration runs show |
| `windowMm` | 80 | How early or late a board may reach beam 2 | About 3 × the worst arrival offset seen in calibration, at least 20 mm |
| `maxBoardMm` | 700 | Longest stretch that is still one board | Longest product + 10%, and less than two of the shortest boards |
| `stopAfterS` | 2 | No counts for this long = stopped | Longer than the slowest normal pulse gap |
| `setSpeedMmS` | 50 | The line's normal speed | From the conveyor's setting (m/min ÷ 0.06) |
| `slowRatio`, `slowAfterS` | 0.8, 3 | Slow = below this share of set speed for this long | Agree with the area's process owner |
| `encoderQuietS` | 0.5 | A sensor edge after this long with no counts = encoder fault | Several times the pulse gap at the slowest speed |
| `maxDwellS` | empty (28 s in the speed-drop demo) | Time limit between the beams | Empty for pass-through; the process limit for timed chambers |
| `firstId` | 127118 | First PCB number | Or take numbers from the production system (section 14) |

## 10. Calibration

1. **Beam distance.** Measure beam 1 to beam 2 along the board path. Set
   `sensorGapMm`.
2. **mm per count.** Start from π × roller Ø / pulses per rev. Run one board of
   known length (measured with calipers) through ten times. Then:
   `new mmPerCount = old mmPerCount × true length / average measured length`.
3. **Speed check.** Time a board over a marked distance with a stopwatch and
   compare with the dashboard speed.
4. **Holes.** Run the product with the largest holes and slots. No extra
   boards should appear. If they do, raise `minGapMm`.
5. **Arrival window.** Run 20 boards. For each, note how far its arrival at
   beam 2 was from expected (`count at beam 2 − expected count`). Set
   `windowMm` to about three times the worst one.
6. **Repeat after maintenance** on the rollers, belt or encoder.

## 11. Commissioning tests

Each demo scenario is also a test to run on the real line. Run them with the
area's process owner present.

| Demo scenario | How to stage it on the line | Expected result |
| --- | --- | --- |
| Normal cycle | Run 10 boards of known length | All clean, each length within ±1 mm of the caliper reading |
| Board does not exit | Feed a board, stop and lock out the line, remove the board from the chamber, restart | "Did not exit" for that board; the boards after it still match |
| Size mismatch | Hard to stage safely; replay a recorded sensor log with one exit length edited | "Size mismatch" for that board |
| Boards touching | Load two boards with no gap | "Too long" at the entry |
| Line stop | Press the normal stop (not the emergency stop) with a board inside, restart | No fault; that board's time inside is longer |
| Speed drop | Lower the conveyor speed setting to 70% for 10 s | "Running slow", with the time speed came back |
| Encoder fault | Only if the encoder connector is outside the guards: unplug it while boards run | "Encoder fault" at the next board edge |
| Sensor blocked | Cover the sensor 2 receiver with opaque tape | "Sensor 2 blocked" after 700 mm of travel |
| Holes | Run the product with the most holes and slots | No extra boards, no false flags |

## 12. Worked example: PCB 127120

| Step | Count | Calculation |
| --- | --- | --- |
| Beam 1 blocked | 40,000 | `count_lead` |
| Beam 1 clear (held 12 mm) | 43,234 | `(43,234 − 40,000) × 0.157 = 508.0 mm` |
| Expected at beam 2 | 48,149 | `40,000 + 1280 / 0.157` |
| Beam 2 blocked | 48,150 | 1 count from expected, inside ±509 counts (±80 mm) |
| Beam 2 clear | 51,384 | `(51,384 − 48,150) × 0.157 = 508.0 mm`, difference 0.0 mm: **clean** |

## 13. Safety

- This system **monitors only**. It must never be wired into the machine's
  safety circuit, emergency stop or interlocks, and it must not stop the line.
- Mount sensors and the encoder with the line stopped and locked out, following
  the area's lockout procedure.
- Keep every part and cable outside moving parts and guards. Nothing may need a
  guard opened during normal running.
- Near wet process chambers, use sensors and enclosures rated for the chemicals
  and spray (IP65 or better), and keep electronics out of the splash zone.

## 14. Confirm before buying parts

- Conveyor type in each area: roller, edge belt or solid belt (decides the
  sensor mounting in section 4).
- Distance between where the two beams can go, and the line speed range.
- Smallest and largest board length and width, board thickness range, and the
  smallest gap between boards.
- Longest hole or slot along the direction of travel.
- Whether each chamber is pass-through or a timed process, and its time limit.
- Whether boards ever stop inside the chamber on purpose; if so, the "did not
  exit" window must allow for that dwell.
- Which PLC brand the FA department maintains, and whether there is a server on
  the factory network for the broker and monitor service.
- Whether PCB numbers should come from the production system instead of being
  counted here.
