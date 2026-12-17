"""Local-only terrain viewer. Start with python serve.py from any directory."""
import argparse
import errno
import json
import math
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qs, urlsplit

from rasterio.errors import RasterioError

from backend import history, overview
from backend.terrain import Bounds, TerrainError, build_window, point_geo

WEB = Path(__file__).resolve().parent / 'web'
TYPES = {'.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.svg': 'image/svg+xml'}
PNG_LOCK = Lock()


def encode(value):
    return json.dumps(value, allow_nan=False, ensure_ascii=False, separators=(',', ':')).encode()


@lru_cache(maxsize=16)
def window(code, bounds):
    grid = build_window(code, bounds)
    return grid, encode(grid)


@lru_cache(maxsize=6)
def png(bounds):
    return overview.render_png(bounds)


def number(args, key):
    try:
        value = float(args[key][0])
    except (ValueError, KeyError):
        raise TerrainError(f'请提供数值参数 {key}') from None
    if not math.isfinite(value):
        raise TerrainError(f'{key} 必须是有限数值')
    return value


class Handler(BaseHTTPRequestHandler):
    def send(self, status, content, mime='application/json'):
        self.send_response(status)
        self.send_header('Content-Type', mime if mime == 'image/png' else mime + '; charset=utf-8')
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(content)

    def api(self, req):
        if req.path == '/api/overview':
            return self.send(200, encode(overview.metadata()))
        if req.path not in ('/api/overview.png', '/api/terrain', '/api/geo'):
            return self.send(404, encode({'error': '接口不存在'}))
        args = parse_qs(req.query, keep_blank_values=True)
        if any(len(values) != 1 for values in args.values()):
            raise TerrainError('请勿重复传入参数')
        bounds = None
        if any(k in args for k in Bounds._fields):
            bounds = Bounds(*(number(args, k) for k in Bounds._fields))
        if req.path == '/api/overview.png':
            # 连续缩放产生并发请求时，限制同时解码的大图数。
            with PNG_LOCK:
                image = png(bounds)
            return self.send(200, image, 'image/png')
        code = args.get('code', [''])[0]
        if req.path == '/api/terrain':
            return self.send(200, window(code, bounds)[1])
        x, y = number(args, 'x'), number(args, 'y')
        return self.send(200, encode(point_geo(window(code, bounds)[0], x, y)))

    def history_request(self):
        path = urlsplit(self.path).path
        try:
            host = self.headers.get('Host', '')
            port = self.server.server_port
            if (host not in (f'127.0.0.1:{port}', f'localhost:{port}') or
                    self.headers.get('Origin', f'http://{host}') != f'http://{host}'):
                raise history.HistoryError('历史库仅允许本机同源访问', 403)
            body = b''
            if self.command in ('POST', 'PUT'):
                size = int(self.headers.get('Content-Length', '0'))
                maximum = history.limit('grid' if path.endswith('/grid') else 'header' if path == '/api/history' else 'block')
                if not 0 <= size <= maximum:
                    raise history.HistoryError('历史分块过大', 413)
                if size and self.headers.get_content_type() != 'application/json':
                    raise history.HistoryError('需要 JSON 数据', 415)
                body = self.rfile.read(size)
                history.require(len(body) == size, '历史分块传输中断')
            result = history.dispatch(self.command, path, body)
        except history.HistoryError as exc:
            return self.send(exc.status, encode({'error': str(exc)}))
        except history.INVALID:
            return self.send(400, encode({'error': '历史记录格式无效或数据损坏'}))
        except OSError as exc:
            self.log_error('%s', exc)
            full = exc.errno == errno.ENOSPC
            message = '磁盘空间不足，无法保存历史' if full else '无法读写本机历史库，请检查目录权限与磁盘空间'
            return self.send(507 if full else 503, encode({'error': message}))
        return self.send(200, result)

    do_POST = do_PUT = do_DELETE = history_request

    def do_GET(self):
        try:
            req = urlsplit(self.path)
            if req.path.startswith('/api/history'):
                return self.history_request()
            if req.path.startswith('/api/'):
                return self.api(req)
            file = (WEB / (req.path.lstrip('/') or 'index.html')).resolve()
            if file.is_relative_to(WEB) and file.suffix in TYPES and file.is_file():
                return self.send(200, file.read_bytes(), TYPES[file.suffix])
            self.send(404, encode({'error': '资源不存在'}))
        except (ConnectionResetError, BrokenPipeError):
            pass
        except TerrainError as exc:
            self.send(400, encode({'error': str(exc)}))
        except ValueError as exc:
            self.log_error('%s', exc)
            self.send(400, encode({'error': '数据或坐标无效，请检查地形范围'}))
        except (OSError, RuntimeError, RasterioError) as exc:
            self.log_error('%s', exc)
            self.send(503, encode({'error': 'DEM 不可用，请检查数据目录或切换合成地形'}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', default=8765, type=int)
    port = parser.parse_args().port
    with ThreadingHTTPServer(('127.0.0.1', port), Handler) as httpd:
        print(f'Mountainous UAV Simulator  http://127.0.0.1:{httpd.server_port}/   Ctrl+C to stop', flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
