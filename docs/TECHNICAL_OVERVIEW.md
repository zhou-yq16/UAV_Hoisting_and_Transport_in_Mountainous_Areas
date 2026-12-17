# Technical Overview

## Application structure

- `web/` contains the browser interface, rendering, controls, terrain interaction, planning, and simulation modules. It uses native JavaScript modules and does not require a frontend build step.
- `backend/` contains the local terrain and history services.
- `serve.py` serves the web interface and local APIs on loopback. It is required for terrain loading and persistent history; opening `web/index.html` directly is not a supported launch method.
- `tests/` contains Python and JavaScript unit tests and browser regression scripts.

## Coordinate and terrain model

The local simulation uses an east-north-up coordinate frame in metres. Geographic terrain is projected into a local working grid before simulation. Terrain queries, profile display, collision checks, and height-above-ground calculations use the task grid. Start and destination pads are modeled as temporary level work areas with transition zones.

The optional Qilian Mountains raster has 30 m resolution. It represents regional terrain only; it cannot resolve site-scale support surfaces, vegetation canopy, wires, or other small obstacles. The simulator does not convert the source vertical datum.

## Dynamics and control

The simulation includes aircraft and payload translational and rotational states, cable forces, contact response, and configurable control and environment parameters. Flexible cables are represented by discrete physical elements and rendered with smoothed geometry. Aircraft profiles and task settings are stored with flight records so a replay retains the configuration used when it was created.

The autonomous planner searches for a terrain-aware route subject to configured clearance and height constraints. Preferred cruise height is a planning objective; the configured above-ground ceiling is a hard constraint. Safety thresholds are simulation indicators and do not constitute an operational safety case.

## Records and privacy

The local server stores flight history under `.local/history/`. Records are local to the machine running the server unless a user explicitly exports them. JSON exports contain task configuration and terrain data; CSV exports contain sampled flight measurements.

## Limitations

This is a research prototype. Aircraft and cable behavior are not validated against a certified flight controller or calibrated full-scale test program. Wind, vegetation, terrain, collisions, and route feasibility are simplified models. Do not use simulator output for real flight authorization, lift planning, rigging selection, or construction-site safety decisions.
