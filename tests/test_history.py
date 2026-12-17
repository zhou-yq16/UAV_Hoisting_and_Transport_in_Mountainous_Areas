"""HTTP history regression. No real archive, DEM or fixed port required."""
from contextlib import contextmanager
import errno
import hashlib
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import serve
from backend import history


class Quiet(serve.Handler):
    def log_message(self, *args):
        pass


@contextmanager
def server(root):
    with patch.object(history, 'ROOT', root), ThreadingHTTPServer(('127.0.0.1', 0), Quiet) as httpd:
        worker = Thread(target=httpd.serve_forever, args=(.01,))
        worker.start()
        try:
            yield httpd.server_address
        finally:
            httpd.shutdown()
            worker.join()


def fixture(seconds=10):
    pads = [dict(id='A', x=0, y=0, z=0), dict(id='B', x=80, y=0, z=0)]
    face = [dict(x=x, y=y, z=0, light=1, soil=1) for x, y in [(0, 0), (100, 0), (100, 100)]]
    grid = dict(code='flat', pads=pads, nx=5, ny=5, stepX=100, stepY=100, halfX=200, halfY=200,
                heights=[0]*25, mask=[1]*25, light=[1]*25, min=0, max=0, range=0, interval=20,
                patches=[[12, [face]]], query='code=flat')
    raw = history.encode(grid)
    p = dict(x=0, y=0, z=6)
    initial = dict(drone=p, hook=p, cargo=p, phase='起吊', time=0, tension=200, attached=True)
    last = dict(initial, phase='交付完成', done=True, time=seconds, tension=None, attached=False)
    scenario = dict(config=dict(kind='box', mass=20, length=6), pads=pads, terrain='code=flat')
    h = dict(formatVersion=1, modelVersion='P2', terrainHash=hashlib.sha256(raw).hexdigest(),
             terrainCode='flat', scenario=scenario, ticks=seconds*120, peaks={'tension': initial},
             counts=dict(samples=seconds*30+1, events=2, controls=1), latest=last)
    return h, raw, initial


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.address = self.enterContext(server(self.root))
        self.head, self.raw, self.first = fixture()

    def http(self, method='GET', route='', data=None, status=200, **headers):
        conn = HTTPConnection(*self.address, timeout=10)
        body = data if data is None or isinstance(data, bytes) else history.encode(data)
        try:
            conn.request(method, '/api/history'+route, body, {'Content-Type': 'application/json', **headers})
            response = conn.getresponse()
            value = json.loads(response.read())
            self.assertEqual(response.status, status, value if status == 200 else route)
            if status != 200:
                self.assertTrue(value['error'])
            return value
        finally:
            conn.close()

    def upload(self):
        route = '/' + self.http('POST', data=self.head)['id']
        self.http('PUT', route+'/grid', self.raw)
        rows = [dict(self.first, time=i/30) for i in range(300)] + [self.head['latest']]
        self.http('PUT', route+'/samples/0', rows[:256])
        self.http('PUT', route+'/samples/1', rows[256:])
        self.http('PUT', route+'/events/0', [self.first, self.head['latest']])
        self.http('PUT', route+'/controls/0', [dict(tick=0, east=1)])
        return route

    def test_publish_reopen_delete(self):
        route = self.upload()
        self.assertEqual(self.http(), [])
        self.http('POST', route+'/commit')
        self.assertEqual(self.http()[0]['result'], '完成')
        self.assertEqual(self.http(route=route+'/samples/1')[-1], self.head['latest'])
        self.assertEqual(self.http(route=route+'/grid'), json.loads(self.raw))
        self.assertEqual(self.http(route=route)['modelVersion'], 'P2')
        self.http('PUT', route+'/controls/0', [], 404)
        self.http('DELETE', route)
        self.http(route=route, status=404)
        self.assertEqual(self.http(), [])

    def test_bad_blocks_and_disk_full_are_isolated(self):
        good = self.upload()
        self.http('POST', good+'/commit')
        route = self.upload()
        self.http('PUT', route+'/samples/2', [], 400)
        self.http('PUT', route+'/events/0', [self.first, self.first])
        self.http('POST', route+'/commit', status=400)
        self.http('PUT', route+'/grid', b'{}')
        self.assertIn('地形', self.http('POST', route+'/commit', status=400)['error'])
        self.http('DELETE', route+'/pending')
        with patch.object(history, 'write', side_effect=OSError(errno.ENOSPC, 'full')):
            self.assertIn('空间', self.http('POST', data=self.head, status=507)['error'])
        self.assertEqual([r['id'] for r in self.http()], [good[1:]])
        self.assertEqual(len(list(self.root.iterdir())), 1)

    def test_tampering_or_missing_block(self):
        route = self.upload()
        folder = self.root / (route[1:] + '.part')
        (folder/'events-0').unlink()
        self.http('POST', route+'/commit', status=404)
        self.http('PUT', route+'/events/0', [self.first, self.head['latest']])
        self.http('POST', route+'/commit')
        saved = self.root / route[1:]
        (saved/'samples-0').write_bytes((saved/'samples-1').read_bytes())
        self.assertIn('校验', self.http(route=route+'/samples/0', status=400)['error'])
        (saved/'header').write_bytes(b'broken')
        self.assertIn('error', self.http()[0])
        self.http('DELETE', route)

    def test_cross_block_time_and_grid_mismatch(self):
        route = self.upload()
        rows = [dict(self.first, time=i/30) for i in range(256, 300)] + [self.head['latest']]
        rows[0]['time'] = 255/30
        self.http('PUT', route+'/samples/1', rows)
        self.assertIn('顺序', self.http('POST', route+'/commit', status=400)['error'])
        self.head['scenario']['pads'][0]['x'] = 1
        mismatch = self.upload()
        self.assertIn('不匹配', self.http('POST', mismatch+'/commit', status=400)['error'])
        self.assertEqual(self.http(), [])

    def test_invalid_headers(self):
        self.http('POST', data=self.head, Origin='http://example.invalid', status=403)
        self.http('POST', data=b'{"x":NaN}', status=400)
        self.http('POST', data=dict(self.head, formatVersion=99), status=400)
        self.http('POST', data=dict(self.head, latest={}), status=400)
        self.http('DELETE', '/bad-id', status=404)
        self.assertEqual(self.http(), [])


if __name__ == '__main__':
    unittest.main()
