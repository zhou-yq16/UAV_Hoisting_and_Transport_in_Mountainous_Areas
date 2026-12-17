import {planRoute} from './core/route-plan.mjs';

self.onmessage = ({data:{grid,config,start}}) => {
  try { self.postMessage({route:planRoute(grid,config,start)}); }
  catch (error) { self.postMessage({error:error.message}); }
};
