import {existsSync,readFileSync} from "node:fs";
export function locations(path="DOORS.txt"){
  if(!existsSync(path))return [];
  const names=readFileSync(path,"utf8").split(/\r?\n/).map(s=>s.normalize("NFC").trim()).filter(s=>s && !s.startsWith("#"));
  validate(names);
  return names;
}
export function validate(names) {
  const seen=new Set();
  for(const name of names){
    if(!name || name.length>40 || /[\p{Cc}\p{Cf}]/u.test(name))throw Error("Use a clear location name up to 40 characters. Check "+name);
    if(seen.has(name.toLowerCase()))throw Error("Repeated location "+name+". Give each sign a distinct name.");
    seen.add(name.toLowerCase());
  }
}
