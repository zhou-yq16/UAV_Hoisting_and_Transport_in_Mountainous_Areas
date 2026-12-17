# Changelog

Changes to the simulator are recorded below.

## 2026-12-16

- Added autonomous hoisting with terrain-following route planning, a preferred above-ground cruise height, a configurable climb and descent speed limit, and a 120 m above-ground hard limit.
- Added the option to display a saved autonomous flight path as a reference during manual operation.
- Added linked tension, swing-angle, and aircraft-height charts to flight replay, with time seeking from chart peaks.
- Added full JSON export, including terrain, and sampled CSV export for saved flights.
- Improved history validation, damaged-record isolation, pause and numerical-error handling, and the mission workflow.

## 2026-12-15 to 2026-12-16

- Added manual hoisting with Mode 1 and Mode 2 controls, GPS and attitude modes, keyboard and gamepad input, camera tracking, and flight replay.
- Added coupled six degree of freedom aircraft and payload models, flexible cable and multi-branch slings, load contact, cable break events, and post-break payload motion.
- Added terrain-aware wind and vegetation visualization, configurable environment settings, and optional vegetation collision.
- Added temporary level pads at task start and destination, rectangular terrain selection, and real-terrain presets.
- Added local persistent flight history, replay controls, event and peak inspection, and task configuration recovery.
