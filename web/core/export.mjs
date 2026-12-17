export function seriesCsv(record){
  const columns=['time_s','phase','drone_x_m','drone_y_m','drone_z_m','cargo_x_m','cargo_y_m','cargo_z_m','agl_m','clearance_m','speed_m_s','tension_top_N','tension_bottom_N','swing_deg','wind_x_m_s','wind_y_m_s','wind_z_m_s','done','error'];
  const quote=value=>{const text=value==null?'':String(value);return /[",\r\n]/.test(text)?`"${text.replaceAll('"','""')}"`:text;};
  const rows=record.samples.map(f=>[f.time,f.phase,f.drone?.x,f.drone?.y,f.drone?.z,f.cargo?.x,f.cargo?.y,f.cargo?.z,f.agl,f.clearance,f.speed,f.tension,f.bottomTension,f.swing,f.wind?.x,f.wind?.y,f.wind?.z,f.done,f.error]);
  return '\ufeff'+[columns,...rows].map(row=>row.map(quote).join(',')).join('\r\n');
}
export function sessionJson({record,grid}){
  const terrain={...grid,patches:[...grid.patches]};
  return JSON.stringify({format:'uav-hoisting-session',formatVersion:1,record,grid:terrain},(_,value)=>ArrayBuffer.isView(value)?Array.from(value):value,2);
}
export function downloadText(name,text,type){
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
