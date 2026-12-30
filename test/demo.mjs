import {locations} from "../lib/locations.mjs";
import {runtime,door,code} from "./runtime.mjs";
const labels=locations(new URL("../DOORS.txt",import.meta.url));
const places=labels.length?labels:["Test desk",...Array.from({length:11},(_,n)=>"Demo door "+String(n+2).padStart(2,"0"))];
const signs=Object.fromEntries(places.map((name,i)=>[i?door+"B"+i:door,{name}]));
const mf=runtime({env:{DOORS:JSON.stringify(signs)},send:msg=>console.log(new Date().toLocaleTimeString(),"Simulated phone ·",msg.title,msg.message,msg.click||"")});
const host=(await mf.ready).origin;
console.log(`
  QR Doorbell   /   LOCAL DEMO
  No messages go to real phones. Only use sample data.

  1. Open ${host}/desk and sign in with ${code}
  2. Start a shift. Leave that tab open.
  3. Open a location link in another tab.
${Object.entries(signs).map(([key,d])=>"     "+d.name+"   "+host+"/d/"+key).join("\n")}
  4. Watch this terminal for the simulated alert and answer at the desk.

  Ctrl+C stops the demo and clears its temporary records.
`);
process.on("SIGINT",async()=>{await mf.dispose();process.exit(0)});
