"""Local flight archive. Publish a complete, verified directory in one rename."""
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
from threading import Lock
import time
import uuid

ROOT = Path(__file__).resolve().parents[1] / '.local' / 'history'
BLOCK = 256
SERIES = ('samples', 'events', 'controls')
ID = r'[0-9a-f]{32}'
ROUTE = re.compile(rf'/api/history(?:/({ID})(?:/(grid|commit|pending|(?:samples|events|controls)/[0-9]{{1,6}}))?)?')
LOCK = Lock()


class HistoryError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(condition, message='记录字段无效'):
    if not condition:
        raise HistoryError(message)


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def point(value):
    return isinstance(value, dict) and all(number(value.get(k)) for k in 'xyz')


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()


def decode(raw):
    def finite(text):
        value = float(text)
        require(math.isfinite(value), '记录含无效数值')
        return value
    return json.loads(raw.decode('utf-8'), parse_float=finite, parse_constant=finite)


def frame(row, duration):
    require(isinstance(row, dict) and number(row.get('time')) and 0 <= row['time'] <= duration + 1e-8
            and all(point(row.get(k)) for k in ('drone', 'hook', 'cargo'))
            and isinstance(row.get('phase'), str), '历史帧时间或位置无效')
    for key in ('tension', 'bottomTension', 'swing', 'swingRate', 'peakTension', 'peakBottomTension', 'peakSwing', 'yaw'):
        require(row.get(key) is None or number(row[key]), '历史帧读数无效')
    for key in ('droneQ', 'cargoQ'):
        q = row.get(key)
        require(q is None or (isinstance(q, list) and len(q) == 4 and all(map(number, q))), '姿态无效')
    for key in ('droneOmega', 'cargoOmega', 'wind'):
        require(row.get(key) is None or point(row[key]), '角速度或风矢量无效')
    for key in ('peakTensionTime', 'peakBottomTensionTime', 'peakSwingTime'):
        stamp = row.get(key)
        require(stamp is None or (number(stamp) and 0 <= stamp <= duration + 1e-8), '子步峰值时间无效')
    require(row.get('mode') in (None, 'gps', 'atti'), '飞行模式无效')
    nodes = row.get('nodes')
    require(nodes is None or (isinstance(nodes, list) and all(map(point, nodes))), '绳节点无效')


def validate_header(h):
    require(isinstance(h, dict) and type(h.get('formatVersion')) is int and h['formatVersion'] in (1, 2),
            '历史记录格式版本不兼容')
    require(isinstance(h['modelVersion'], str) and 0 < len(h['modelVersion']) <= 96, '模型版本无效')
    ticks = h['ticks']
    require(type(ticks) is int and 0 <= ticks <= 120 * 86400, '记录步数无效')
    for key in SERIES:
        n = h['counts'][key]
        require(type(n) is int and (0 if key == 'controls' else 1) <= n <= ticks + (key != 'controls'),
                '记录条数无效')
    require(not ticks or h['counts']['controls'] > 0, '历史输入缺失')
    require(h['counts']['samples'] >= ticks // 4 + 1, '历史采样缺失')
    frame(h['latest'], ticks / 120)
    require(abs(h['latest']['time'] - ticks / 120) < 1e-8, '记录时长与步数不符')
    for key, peak in h.get('peaks', {}).items():
        require(key in ('tension', 'bottomTension', 'swing') and number(peak[key]), '峰值无效')
        frame(peak, ticks / 120)
    cfg = h['scenario']['config']
    require(cfg['kind'] in ('box', 'beam') and all(number(cfg[k]) and cfg[k] > 0 for k in ('length', 'mass')),
            '载荷参数无效')
    pads = h['scenario']['pads']
    require(isinstance(pads, list) and len(pads) == 2 and all(map(point, pads))
            and {p['id'] for p in pads} == {'A', 'B'}, '平台参数无效')
    require(isinstance(h['terrainCode'], str) and h['terrainCode'] and re.fullmatch('[a-f0-9]{64}', h['terrainHash']), '地形标识无效')


def validate_grid(raw, h):
    require(hashlib.sha256(raw).hexdigest() == h['terrainHash'], '历史地形校验失败')
    g = decode(raw)
    scenario = h['scenario']
    require(g['code'] == h['terrainCode'] and g['pads'] == scenario['pads'] and
            (not scenario.get('terrain') or scenario['terrain'] == g.get('query')), '地形或平台与飞行记录不匹配')
    nx, ny = g['nx'], g['ny']
    require(all(type(v) is int and 2 <= v <= 201 for v in (nx, ny)), '地形尺寸无效')
    for axis, n in [('X', nx), ('Y', ny)]:
        step = g['step' + axis]
        require(number(step) and step > 0 and g['half' + axis] == (n - 1) * step / 2, '地形范围无效')
    for key in ('heights', 'light', 'mask'):
        values = g[key]
        require(isinstance(values, list) and len(values) == nx * ny and all(map(number, values)), '地形格点无效')
    require(all(m in (0, 1) for m in g['mask']) and any(g['mask']) and
            all(number(g[k]) for k in ('min', 'max', 'range', 'interval')), '地形高程或掩膜无效')
    require(isinstance(g['patches'], list) and g['patches'], '整平网格缺失')
    seen = set()
    for i, faces in g['patches']:
        require(type(i) is int and 0 <= i < nx*(ny-1) and i % nx < nx-1 and i not in seen and
                isinstance(faces, list) and faces, '整平格点无效')
        seen.add(i)
        for face in faces:
            require(len(face) == 3 and all(point(p) and number(p['light']) and number(p['soil']) for p in face),
                    '整平三角面无效')


def limit(part):
    return (8 if part == 'grid' else 1 if part == 'header' else 2) * 1024**2


def digest(folder, part, raw):
    # Bind the bytes to the archive and position, including before publication.
    return hashlib.sha256(f'{folder.name[:32]}/{part}\n'.encode() + raw).hexdigest().encode()


def write(folder, part, raw):
    require(len(raw) <= limit(part), '历史分块过大')
    target = folder / part.replace('/', '-')
    with (folder / 'writing.tmp').open('wb') as stream:
        stream.write(digest(folder, part, raw) + b'\n')
        stream.write(raw)
    (folder / 'writing.tmp').replace(target)


def read(folder, part):
    try:
        path = folder / part.replace('/', '-')
        with path.open('rb') as stream:
            checksum = stream.read(65)
            require(path.stat().st_size <= limit(part) + 65, '历史分块过大')
            raw = stream.read()
    except FileNotFoundError:
        raise HistoryError('历史记录或分块缺失', 404) from None
    require(len(raw) <= limit(part) and checksum == digest(folder, part, raw) + b'\n',
            '历史记录校验失败，分块可能已损坏')
    return raw


def header(folder):
    h = decode(read(folder, 'header'))
    validate_header(h)
    return h


def verify_series(folder, h, key):
    count = h['counts'][key]
    previous = -1
    next_sample = 0
    for start in range(0, count, BLOCK):
        rows = decode(read(folder, f'{key}/{start // BLOCK}'))
        require(isinstance(rows, list) and len(rows) == min(BLOCK, count - start), '历史分块条数不符')
        for row in rows:
            if key == 'controls':
                stamp = row['tick']
                require(type(stamp) is int and 0 <= stamp < h['ticks'], '输入步号无效')
                for axis in ('forward', 'right', 'up', 'yaw', 'east', 'north'):
                    require(axis not in row or number(row[axis]), '杆量无效')
            else:
                frame(row, h['latest']['time'])
                stamp = row['time']
                tick = round(stamp * 120)
                require(abs(tick - stamp * 120) < 1e-6, '历史时间未对齐物理步')
                if key == 'samples':
                    require(tick <= next_sample, '历史采样缺失')
                    if tick == next_sample:
                        next_sample += 4
                if tick == h['ticks']:
                    require(row == h['latest'], '历史末帧不一致')
            require(stamp > previous and (previous >= 0 or stamp == 0), '历史帧时间顺序无效')
            previous = stamp
        del rows
    if key == 'samples':
        require(next_sample > h['ticks'], '历史末尾采样缺失')
    if key != 'controls' and (h['latest'].get('done') or h['latest'].get('error')):
        require(previous == h['latest']['time'], '历史终态缺失')


def summary(folder):
    h = header(folder)
    cfg, last = h['scenario']['config'], h['latest']
    return dict(id=folder.name, savedAt=h['savedAt'], terrain=h['terrainCode'], pads=h['scenario']['pads'],
                kind=cfg['kind'], mass=cfg['mass'], duration=last['time'], modelVersion=h['modelVersion'],
                task=cfg.get('task', 'manual'), route=h['scenario'].get('route'),
                result='失败' if last.get('error') else '危险工况' if (last.get('auto') or {}).get('dangerous') else '完成' if last.get('done') else '未完成')


INVALID = (ValueError, KeyError, TypeError, IndexError, AttributeError, RecursionError, OverflowError)


def listing():
    records = []
    for folder in ROOT.iterdir() if ROOT.exists() else ():
        if not re.fullmatch(ID, folder.name) or not folder.is_dir():
            continue
        try:
            records.append(summary(folder))
        except (OSError, *INVALID) as exc:
            records.append(dict(id=folder.name, savedAt=0, error=str(exc) if isinstance(exc, HistoryError)
                                else '记录损坏或无法读取'))
    return sorted(records, key=lambda row: row['savedAt'], reverse=True)


def dispatch(method, path, body=b''):
    match = ROUTE.fullmatch(path)
    if not match:
        raise HistoryError('历史接口不存在', 404)
    uid, part = match.groups()
    with LOCK:
        if not uid:
            if method == 'GET':
                return encode(listing())
            if method == 'POST':
                h = decode(body)
                validate_header(h)
                h['savedAt'] = time.time_ns() // 1_000_000
                uid = uuid.uuid4().hex
                folder = ROOT / (uid + '.part')
                folder.mkdir(parents=True)
                try:
                    write(folder, 'header', encode(h))
                except Exception:
                    shutil.rmtree(folder, ignore_errors=True)
                    raise
                return encode({'id': uid})
        else:
            pending, saved = ROOT / (uid + '.part'), ROOT / uid
            if method == 'GET' and part not in ('pending', 'commit'):
                return read(saved, part or 'header')
            if method == 'DELETE' and part in (None, 'pending'):
                target = pending if part else saved
                if not target.is_dir():
                    raise HistoryError('记录已不存在', 404)
                shutil.rmtree(target)
                return encode({'id': uid})
            if not pending.is_dir():
                raise HistoryError('待保存记录不存在', 404)
            h = header(pending)
            if method == 'PUT' and part and part not in ('pending', 'commit'):
                if part != 'grid':
                    key, index = part.split('/')
                    require(str(int(index)) == index and int(index)*BLOCK < h['counts'][key], '分块编号无效')
                write(pending, part, body)
                return encode({'id': uid})
            if method == 'POST' and part == 'commit':
                validate_grid(read(pending, 'grid'), h)
                for key in SERIES:
                    verify_series(pending, h, key)
                pending.rename(saved)
                return encode({'id': uid})
    raise HistoryError('历史请求方法无效', 405)
