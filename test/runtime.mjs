// Local-only Cloudflare Workers runtime. No real subscriptions or credentials.
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
const src = fileURLToPath(new URL("../src/",import.meta.url));
export const door = "SampleDeskForTestOnly2026";
export const code = "TEST-2468-ABCD";
export function runtime({send,transform=x=>x,persist,port=0,env={}}={}) {
  const modules=["worker.js","desk.html","visitor.html"].map(path=>({
    path:src+path,type:path.endsWith(".js")?"ESModule":"Text",
    contents:transform(readFileSync(src+path,"utf8"),path)
  }));
  return new Miniflare(convertV4MiniflareOptions({
    host:"127.0.0.1",port,modulesRoot:src,modules,compatibilityDate:"2026-12-01",
    durableObjects:{DESK:{className:"Desk",useSQLite:true}},resourcePersistencePath:persist,cf:false,
    bindings:{
      OWNER_CODE:code.replaceAll("-",""),OWNER_NAME:"Test supervisor",OWNER_CHANNEL:"test-demo",
      DOORS:JSON.stringify({[door]:{name:"Test desk"}}), SIGNING_KEY:randomBytes(32).toString("hex"),
      NTFY_SERVER:"https://test.invalid",BACKUP_PHONE:"",RETENTION_DAYS:"90", ...env
    },
    outboundService: async request=>{
      const msg=await request.json();
      const status=(await send?.(msg))||200;
      return Response.json({id:"demo",topic:msg.topic,event:"message"},{status});
    }
  }));
}
