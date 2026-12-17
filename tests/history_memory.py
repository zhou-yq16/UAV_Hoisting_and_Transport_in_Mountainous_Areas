"""Measure archive service allocations with a separate Node client and real solver."""
import gc
from pathlib import Path
import subprocess
import sys
import tempfile
import tracemalloc

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_history import server

CLIENT = """
import {makeRecord} from './web/core/record.mjs';
import {createCoupledFlight} from './web/core/coupled.mjs';
import {prepare} from './web/render.mjs';
import {buildTerrain} from './web/core/pads.mjs';
import {saveFlight,loadFlight} from './web/history.mjs';
const [base,seconds]=process.argv.slice(1),send=globalThis.fetch;
globalThis.fetch=(path,options)=>send(base+path,options);
const query='code=flat', raw=await (await fetch('/api/terrain?'+query)).json();
const grid=buildTerrain(prepare({...raw,query}),[{id:'A',x:0,y:0},{id:'B',x:80,y:0}]);
const config={kind:'box',mass:20,length:6,segments:8,windX:2,windY:0};
const mb=()=>{global.gc();return process.memoryUsage().heapUsed/2**20;};
const baseline=mb();
const record=makeRecord(createCoupledFlight(grid,config),{config,pads:grid.pads,terrain:query});
let tick=0;
record.advance(Number(seconds),()=>({forward:0,right:0,up:tick++<360?1:0,yaw:0,mode:'gps',layout:'mode2',release:false}));
if(record.ticks!==120*seconds)throw Error(record.latest.error||'unexpected stop');
const live=mb();
const id=await saveFlight({record,grid});
const {record:replay}=await loadFlight(id);
if(replay.latest.time!==record.latest.time||replay.samples.length!==record.samples.length)throw Error('incomplete');
console.log(`${seconds}s: ${record.samples.length} samples, ${record.events.length} events, `+
  `Node live heap +${(live-baseline).toFixed(2)} MiB, additional replay heap +${(mb()-live).toFixed(2)} MiB`);
"""


def measure(seconds):
    with tempfile.TemporaryDirectory() as tmp, server(Path(tmp)) as address:
        gc.collect()
        tracemalloc.start()
        subprocess.run(['node', '--expose-gc', '--input-type=module', '-e', CLIENT,
                        'http://%s:%s' % address, str(seconds)], check=True, cwd=Path(__file__).resolve().parents[1])
        gc.collect()
        current, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        size = sum(p.stat().st_size for p in Path(tmp).rglob('*') if p.is_file())
        print(f'Archive {size/2**20:.2f} MiB, Python peak {peak/2**20:.2f} MiB, retained {current/2**20:.2f} MiB', flush=True)


if __name__ == '__main__':
    for duration in (60, 600):
        measure(duration)
