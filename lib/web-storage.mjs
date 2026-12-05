// The sandbox has an opaque origin. Expose only this product's own saved
// key/value pairs, with the synchronous interface browser apps expect.
export function installPreviewStorage(send, seed) {
  for (const kind of ['localStorage','sessionStorage']) {
    const values=new Map(Object.entries(seed?.[kind] || {}).filter(([,v])=>typeof v==='string'));
    const change=(op,key,value)=>{
      const next=new Map(values);
      if(op==='clear') next.clear();
      if(op==='setItem') next.set(key,value);
      if(op==='removeItem') next.delete(key);
      if(JSON.stringify(Object.fromEntries(next)).length>65536) throw new DOMException('Preview storage quota exceeded.','QuotaExceededError');
      values.clear();
      for(const [k,v] of next) values.set(k,v);
      send({kind:'storage',area:kind,op,key,value});
    };
    const api=Object.create(null);
    Object.defineProperties(api,{
      length:{get:()=>values.size,configurable:true},
      key:{value:i=>[...values.keys()][Number(i)>>>0] ?? null,configurable:true},
      getItem:{value:k=>values.get(String(k)) ?? null,configurable:true},
      setItem:{value:(k,v)=>change('setItem',String(k),String(v)),configurable:true},
      removeItem:{value:k=>change('removeItem',String(k)),configurable:true},
      clear:{value:()=>change('clear'),configurable:true},
    });
    const storage=new Proxy(api,{
      get:(target,k)=>Reflect.has(target,k)||typeof k!=='string' ? Reflect.get(target,k) : values.get(k),
      set:(_,k,v)=>{change('setItem',String(k),String(v));return true;},
      deleteProperty:(_,k)=>{change('removeItem',String(k));return true;},
      ownKeys:()=>[...values.keys()],
      has:(target,k)=>Reflect.has(target,k)||values.has(k),
      getOwnPropertyDescriptor:(target,k)=>Reflect.getOwnPropertyDescriptor(target,k) ||
        (values.has(k)?{value:values.get(k),enumerable:true,configurable:true,writable:true}:undefined),
    });
    Object.defineProperty(window,kind,{value:storage,configurable:true});
  }
}
