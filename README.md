# 复杂山区无人机吊运仿真平台

**Mountainous UAV Hoisting & Transport Simulator**

本地浏览器运行的山区无人机吊运仿真研究与训练原型。界面目前提供中文操作。平台包含地形选择、临时起降场、手动与自动吊运、无人机和载荷六自由度动力学、柔性吊索、风场与植被，以及飞行记录和回放。

> 本项目不是实际飞行规划或安全放行工具。仿真结果不能代替现场勘察、索具设计、作业风险评估或飞行许可。

## 平台效果 / Screenshots

### 无人机、吊索与载荷三维建模 / Aircraft, cable, and payload in 3D

![无人机、吊索与载荷三维建模：山区吊运仿真中的无人机、吊索和悬吊载荷](<docs/无人机-吊索-载荷三维建模.png>)

### 自定义起降场地 / Custom terrain and landing sites

![自定义起降场地：祁连山区三维地形、A/B 临时整平场地和地形剖面](<docs/自定义起降场地.png>)

### 航线规划与吊运仿真（自动与手动） / Route planning and hoisting simulation (autonomous and manual)

![航线规划与吊运仿真：三维场景中对比自动规划路线与实际飞行轨迹](<docs/航线规划与吊运仿真[自动+手动].png>)

## 中文使用说明

### 环境要求

- Python 3.11 或更高版本
- `requirements.txt` 中的 Python 依赖
- 现代浏览器
- 可选：下方说明的祁连山 DEM

运行 JavaScript 单元测试需要 Node.js 22 或更高版本。浏览器回归测试还需要 Playwright 和 Microsoft Edge。

### 安装与启动

在仓库根目录运行：

```sh
python -m pip install -r requirements.txt
python serve.py
```

浏览器访问 <http://127.0.0.1:8765/>。服务仅监听本机。按 Ctrl+C 停止；如需更换端口，可运行 `python serve.py --port 8766`。

没有 DEM 时，应用仍可启动并使用内置合成地形进行基本体验。安装 DEM 后，才可加载祁连山真实地形预设。

### 可选：祁连山 DEM 数据

下载并解压祁连山地区 30 m 分辨率 DEM 数据，将栅格放到仓库根目录下的以下路径：

```text
祁连山地区30 m分辨率数字高程模型（DEM）数据/
└── SRTM_v41_1s_QilianMountains/
    └── SRTM_1s_QilianMountains.tif
```

该栅格未包含在本仓库中。数据由中国科学院西北生态环境资源研究院甘肃省祁连山生态环境研究中心制作。引用信息：

> 张举涛、张成琦、冯起（2020），祁连山地区 30 m 分辨率数字高程模型（DEM）数据，国家冰川冻土沙漠科学数据中心，DOI：<https://doi.org/10.12072/ncdc.qlsst.db0007.2020>

仿真器不会转换数据的垂直基准。该 DEM 不能提供场地级支撑面、树冠、导线或临时施工设施信息。

### 快速开始

在吊运仿真页面打开 **S2 练习场**。默认工况为 20 kg 箱体、6 m 主索、无风，无人机机头朝北，B 点约在右侧 80 m 处。

1. 点击“开始仿真”，按 **W** 上升，直到载荷离地净空约 8 m。
2. 按 **→** 向右平移。到达目标点前松开摇杆，等待载荷摆动减弱。
3. 按 **S** 下降。载荷在目标平台上稳定后，按 **G** 脱钩并结束任务。
4. 如需之后回放，请在重置或关闭页面前，从历史记录面板保存本次飞行。

| 操控布局 | W / S | A / D | ↑ / ↓ | ← / → |
|---|---|---|---|---|
| 美国手 Mode 2 | 上升 / 下降 | 左转 / 右转 | 前进 / 后退 | 左移 / 右移 |
| 日本手 Mode 1 | 前进 / 后退 | 左转 / 右转 | 上升 / 下降 | 左移 / 右移 |

按 `1` 选择 GPS 定位模式，按 `2` 选择姿态模式。空格暂停或继续，`V` 切换相机视角，`C` 切换俯视视角。完整操作方式和视角选项可在应用界面查看。

### 地形与起降场

安装可选 DEM 后，应用提供真实地形预设；也可选择合成测试地形。任务 A、B 场地采用临时的 30 m × 30 m 水平平台，并在周边设置 15 m 过渡区。地形剖面和显示高程仅服务于仿真，不能据此判断真实场地是否适合起降或支撑载荷。

### 飞行记录

记录保存在运行服务的本机 `.local/history/` 目录，不会由应用自动上传。可以回放记录、查看读数、导出 JSON 或 CSV，或用历史工况配置新任务。使用本机历史记录功能时，请保持本地服务运行。

### 模型范围与限制

无人机、飞控、吊索、载荷、风场和植被参数均为仿真输入，未针对特定实机完成标定，也未通过实机认证。30 m 地形数据无法表达局部障碍物和地面条件。请勿将仿真结果用于替代现场勘察、索具选型、作业风险评估或飞行放行。

架构与模型范围见[技术概览](docs/TECHNICAL_OVERVIEW.md)，功能变更见[变更记录](CHANGELOG.md)。

### 测试

在仓库根目录运行单元测试：

```sh
python -B -X utf8 -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

### 许可证

当前仓库尚未提供许可证文件。公开可见不代表已授权他人复用、再分发或发布修改版本。计划允许这些用途前，请先选择并添加合适的许可证。

---

## English

A local browser based research and training prototype for UAV hoisting tasks in mountainous terrain. The interface currently provides Chinese controls. Features include terrain selection, temporary landing pads, manual and autonomous hoisting, six degree of freedom aircraft and payload dynamics, flexible cables, wind and vegetation, and flight recording and replay.

> This project is not an operational flight planning or safety approval tool. Simulation results do not replace site surveys, rigging design, operational risk assessment, or flight authorization.

### Requirements

- Python 3.11 or newer
- Python packages listed in `requirements.txt`
- A modern browser
- Optional: the Qilian Mountains DEM described below

Node.js 22 or newer is only needed for the JavaScript unit tests. Browser regression tests additionally require Playwright and Microsoft Edge.

### Install and run

From the repository root, run:

```sh
python -m pip install -r requirements.txt
python serve.py
```

Open <http://127.0.0.1:8765/>. The server listens on the local machine only. Stop it with Ctrl+C. To use a different port, run `python serve.py --port 8766`.

The application starts without the DEM and provides synthetic terrain for basic exploration. Install the DEM to load real Qilian Mountains terrain presets.

### Optional: Qilian Mountains DEM

Download and extract the 30 m Qilian Mountains DEM dataset. Place the raster at this path under the repository root:

```text
祁连山地区30 m分辨率数字高程模型（DEM）数据/
└── SRTM_v41_1s_QilianMountains/
    └── SRTM_1s_QilianMountains.tif
```

The raster is not included in this repository. It was produced by the Gansu Qilian Mountain Ecology Research Center, Northwest Institute of Eco-Environment and Resources, Chinese Academy of Sciences. Please cite it as:

> Zhang, J., Zhang, C., & Feng, Q. (2020). 30 m resolution digital elevation model (DEM) data of the Qilian Mountains region. National Cryosphere Desert Data Center. <https://doi.org/10.12072/ncdc.qlsst.db0007.2020>

The simulator does not convert vertical datums. The DEM does not provide site-level support surfaces, canopy, power lines, or temporary construction features.

### First flight

Open the **S2 Practice Area** from the hoisting simulator. The default scenario uses a 20 kg box, a 6 m main cable, and no wind. The aircraft faces north, with destination B approximately 80 m to the right.

1. Start the simulation and press **W** to climb until the load has about 8 m of ground clearance.
2. Press **Right Arrow** to translate right. Release the control before reaching the destination and allow the load to settle.
3. Press **S** to lower the load. Once it is stable on the destination pad, press **G** to release it and finish the task.
4. To replay the flight later, save it from the history panel before resetting or closing the page.

| Control layout | W / S | A / D | Up / Down | Left / Right |
|---|---|---|---|---|
| Mode 2 (American) | Climb / descend | Yaw left / right | Forward / backward | Translate left / right |
| Mode 1 (Japanese) | Forward / backward | Yaw left / right | Climb / descend | Translate left / right |

Press `1` for GPS position mode and `2` for attitude mode. Space pauses or resumes, `V` changes the camera view, and `C` selects a top-down view. The full controls and camera options are available in the application.

### Terrain and landing pads

Real-terrain presets are available when the optional DEM is installed; synthetic test terrains are also included. Task sites A and B use temporary 30 m by 30 m level pads with a 15 m transition area. Terrain profiles and displayed elevations are for simulation only and do not establish whether a real site is suitable for takeoff, landing, or load support.

### Flight records

Records are stored locally under `.local/history/` on the machine running the server and are not uploaded automatically. You can replay records, inspect measurements, export JSON or CSV, or use a saved configuration to start a new task. Keep the local server running while using local history features.

### Model scope and limitations

Aircraft, flight controller, cable, payload, wind, and vegetation parameters are simulation inputs. They have not been calibrated for a specific aircraft or certified through field testing. The 30 m terrain data cannot represent local obstacles or ground conditions. Do not use simulation results as a substitute for site surveys, rigging selection, operational risk assessment, or flight authorization.

See the [Technical Overview](docs/TECHNICAL_OVERVIEW.md) for architecture and model scope, and the [Changelog](CHANGELOG.md) for feature updates.

### Tests

Run the unit test suites from the repository root:

```sh
python -B -X utf8 -m unittest discover -s tests -v
node --test tests/*.test.mjs
```

### License

No license file is currently provided. Public availability does not grant permission to reuse, redistribute, or publish modified versions of the source. Choose and add a suitable license before allowing such use.
