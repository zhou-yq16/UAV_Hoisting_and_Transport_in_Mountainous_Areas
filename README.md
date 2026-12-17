# Mountainous UAV Hoisting & Transport Simulator

A local browser based simulator for exploring UAV hoisting tasks in mountainous terrain. The interface is currently in Chinese.

The application combines terrain selection, temporary landing pads, manual and autonomous hoisting, six degree of freedom aircraft and payload dynamics, flexible cable behavior, configurable wind and vegetation, and saved flight replay. It is a research and training prototype, not an operational flight planning or safety approval tool.

## Requirements

- Python 3.11 or newer
- Python packages listed in `requirements.txt`
- A modern browser
- Optional: the Qilian Mountains DEM described below

Node.js 22 or newer is only needed to run the JavaScript test suite. Browser regression tests additionally require Playwright and Microsoft Edge.

## Run locally

From the repository root:

```sh
python -m pip install -r requirements.txt
python serve.py
```

Open <http://127.0.0.1:8765/>. The server binds to the local machine. Stop it with Ctrl+C. To use another port, run `python serve.py --port 8766`.

The application can start without the DEM and provides synthetic terrain for basic exploration. Install the DEM to load real Qilian Mountains terrain presets.

## Optional Qilian Mountains DEM

Download and extract the 30 m Qilian Mountains DEM dataset. Place the raster at this exact path under the repository root:

```text
祁连山地区30 m分辨率数字高程模型（DEM）数据/
└── SRTM_v41_1s_QilianMountains/
    └── SRTM_1s_QilianMountains.tif
```

The raster is intentionally not included in this repository. It is produced by the Gansu Qilian Mountain Ecology Research Center, Northwest Institute of Eco-Environment and Resources, Chinese Academy of Sciences. Cite the dataset as:

> Zhang, J., Zhang, C., & Feng, Q. (2020). 30 m resolution digital elevation model (DEM) data of the Qilian Mountains region. National Cryosphere Desert Data Center. https://doi.org/10.12072/ncdc.qlsst.db0007.2020

The simulator does not convert vertical datums. The DEM does not provide site-level ground support, canopy, power lines, or temporary construction features.

## First flight

Open the **S2 Practice Area** from the hoisting simulator. It starts with a 20 kg box, a 6 m main cable, and no wind. The default aircraft heading is north, with the destination approximately 80 m to the right.

1. Start the simulation and use **W** to climb until the load has about 8 m of clearance.
2. Use **Right Arrow** to translate right. Release the control before reaching the destination and allow the load to settle.
3. Use **S** to lower the load. Once it is stable on the destination pad, press **G** to release it and finish the task.
4. Save the flight from the history panel before resetting or closing the page if you want to keep it for later replay.

| Control layout | W / S | A / D | Up / Down | Left / Right |
|---|---|---|---|---|
| Mode 2 (American) | Climb / descend | Yaw left / right | Forward / backward | Translate left / right |
| Mode 1 (Japanese) | Forward / backward | Yaw left / right | Climb / descend | Translate left / right |

`1` selects GPS position mode; `2` selects attitude mode. Space pauses or resumes. `V` changes camera view and `C` selects a top-down view. The full control layout and camera options are available in the interface.

## Terrain and landing pads

The simulator includes real-terrain presets when the optional DEM is installed, plus synthetic test terrains. A and B task sites use temporary 30 m by 30 m level pads with a 15 m transition area. The terrain profile and displayed height are for simulation and do not establish whether a real site is suitable for takeoff, landing, or load support.

## Flight records

Saved records are stored locally in `.local/history/` and are not uploaded by the application. You can replay a record, inspect its measurements, export JSON or CSV, or use its configuration to start a new task. Keep the local server running while using local history features.

## Model scope and limitations

Aircraft, controller, cable, payload, wind, and vegetation parameters are simulation inputs and are not calibrated for a particular aircraft or certified against field operations. The terrain data is 30 m resolution and cannot represent local obstacles or ground conditions. Results must not be used as a substitute for site surveys, rigging design, operational risk assessment, or flight release.

See [Technical overview](docs/TECHNICAL_OVERVIEW.md) for architecture and modeling scope, and [CHANGELOG.md](CHANGELOG.md) for user-facing changes.

## License

No license file is currently provided. Do not assume that public availability grants permission to reuse, redistribute, or publish modified versions of the source. Select and add a license before inviting contributions or reuse.

## Tests

Run the unit test suites from the repository root:

```sh
python -B -X utf8 -m unittest discover -s tests -v
node --test tests/*.test.mjs
```
