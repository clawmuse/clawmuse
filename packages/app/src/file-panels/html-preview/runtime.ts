export const HTML_PREVIEW_BRIDGE_CHANNEL = "paseo:html-preview:v1";

export type HtmlPreviewBridgeRequest =
  | {
      channel: typeof HTML_PREVIEW_BRIDGE_CHANNEL;
      type: "readFile";
      requestId: string;
      href: string;
    }
  | {
      channel: typeof HTML_PREVIEW_BRIDGE_CHANNEL;
      type: "navigate";
      href: string;
    }
  | {
      channel: typeof HTML_PREVIEW_BRIDGE_CHANNEL;
      type: "runtimeIssue";
      kind: "resource" | "script";
      message: string;
      source?: string;
    };

export interface HtmlPreviewReadFileReply {
  channel: typeof HTML_PREVIEW_BRIDGE_CHANNEL;
  type: "readFileResult";
  requestId: string;
  ok: boolean;
  status: number;
  mime: string;
  base64?: string;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseHtmlPreviewBridgeRequest(value: unknown): HtmlPreviewBridgeRequest | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!isRecord(candidate) || candidate.channel !== HTML_PREVIEW_BRIDGE_CHANNEL) return null;

  if (
    candidate.type === "readFile" &&
    typeof candidate.requestId === "string" &&
    typeof candidate.href === "string"
  ) {
    return {
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "readFile",
      requestId: candidate.requestId,
      href: candidate.href,
    };
  }

  if (candidate.type === "navigate" && typeof candidate.href === "string") {
    return {
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "navigate",
      href: candidate.href,
    };
  }

  if (
    candidate.type === "runtimeIssue" &&
    (candidate.kind === "resource" || candidate.kind === "script") &&
    typeof candidate.message === "string"
  ) {
    return {
      channel: HTML_PREVIEW_BRIDGE_CHANNEL,
      type: "runtimeIssue",
      kind: candidate.kind,
      message: candidate.message,
      source: typeof candidate.source === "string" ? candidate.source : undefined,
    };
  }

  return null;
}

export function serializeHtmlPreviewBridgeReply(reply: HtmlPreviewReadFileReply): string {
  return JSON.stringify(reply)
    .replace(/<\/script/gi, "<\\/script")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Builds the inline runtime script injected right after the CSP `<meta>` tag:
 * - Installs ephemeral in-memory `localStorage` / `sessionStorage` when the opaque origin blocks
 *   real Web Storage, so prototypes that store UI state don't throw on load while remaining fully
 *   isolated from Paseo's storage.
 * - Bridges local relative `fetch()` and `XMLHttpRequest` calls to the host via `postMessage`
 *   (remote `http(s):` calls still go straight to native `fetch`/`XHR` under CSP `connect-src 'none'`).
 * - Intercepts non-fragment relative `<a href>` clicks after page handlers run so multi-page
 *   prototypes can navigate between workspace HTML files without breaking `#fragment` navigation.
 * - Reports failed `<script>`/`<link>` loads and uncaught errors to the host so offline CDN
 *   failures show an actionable notice instead of a silent blank screen.
 */
export function createHtmlPreviewRuntimeTag(input: { currentFileName: string }): string {
  const configJson = JSON.stringify({
    channel: HTML_PREVIEW_BRIDGE_CHANNEL,
    currentFileName: input.currentFileName,
  }).replace(/<\/script/gi, "<\\/script");

  const scriptBody = `(function(){
var cfg=${configJson};
var CH=cfg.channel;

function post(msg){
  msg.channel=CH;
  try{
    if(window.ReactNativeWebView&&typeof window.ReactNativeWebView.postMessage==="function"){
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
      return;
    }
  }catch(_e){}
  try{
    if(window.parent&&window.parent!==window){
      window.parent.postMessage(msg,"*");
    }
  }catch(_e){}
}

function makeMemoryStorage(){
  var map=Object.create(null);
  var keys=function(){return Object.keys(map);};
  var api={
    get length(){return keys().length;},
    key:function(i){var k=keys();return i>=0&&i<k.length?k[i]:null;},
    getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(map,k)?map[k]:null;},
    setItem:function(k,v){map[String(k)]=String(v);},
    removeItem:function(k){delete map[String(k)];},
    clear:function(){map=Object.create(null);}
  };
  if(typeof Proxy==="undefined")return api;
  return new Proxy(api,{
    get:function(t,p,r){
      if(p in t)return Reflect.get(t,p,r);
      if(typeof p==="string"&&Object.prototype.hasOwnProperty.call(map,p))return map[p];
      return undefined;
    },
    set:function(t,p,v){
      if(typeof p==="string"&&!(p in t)){map[p]=String(v);return true;}
      return false;
    },
    deleteProperty:function(t,p){
      if(typeof p==="string"&&!(p in t)){delete map[p];return true;}
      return false;
    },
    has:function(t,p){
      return (p in t)||(typeof p==="string"&&Object.prototype.hasOwnProperty.call(map,p));
    },
    ownKeys:function(){return keys();},
    getOwnPropertyDescriptor:function(t,p){
      if(typeof p==="string"&&Object.prototype.hasOwnProperty.call(map,p)){
        return {configurable:true,enumerable:true,value:map[p],writable:true};
      }
      return undefined;
    }
  });
}

function ensureStorage(name){
  try{
    var s=window[name];
    if(s){void s.length;return;}
  }catch(_e){}
  try{
    var mem=makeMemoryStorage();
    Object.defineProperty(window,name,{configurable:true,enumerable:true,get:function(){return mem;}});
  }catch(_e){}
}
ensureStorage("localStorage");
ensureStorage("sessionStorage");

var pending=Object.create(null);
var nextReqId=1;

function handleReply(msg){
  if(!msg||typeof msg!=="object"||msg.channel!==CH||msg.type!=="readFileResult")return;
  var cb=pending[msg.requestId];
  if(!cb)return;
  delete pending[msg.requestId];
  cb(msg);
}
window.__PASEO_HTML_PREVIEW_RECEIVE__=handleReply;
window.addEventListener("message",function(ev){
  if(ev.source===window.parent)handleReply(ev.data);
});

function base64ToBytes(b64){
  if(!b64)return new Uint8Array(0);
  var bin=atob(b64);
  var out=new Uint8Array(bin.length);
  for(var i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
  return out;
}

function normalizeLocalHref(raw){
  if(typeof raw!=="string")return null;
  var trimmed=raw.trim();
  if(!trimmed)return cfg.currentFileName||null;
  var baseHref=(window.location&&window.location.href?window.location.href:"").split("#")[0];
  if(baseHref&&trimmed.split("#")[0]===baseHref){
    return cfg.currentFileName||null;
  }
  if(trimmed.charAt(0)==="#"||trimmed.slice(0,2)==="//")return null;
  if(/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed))return null;
  return trimmed;
}

function requestLocalFile(href){
  return new Promise(function(resolve){
    var id="r"+(nextReqId++);
    var timer=setTimeout(function(){
      if(pending[id]){
        delete pending[id];
        resolve({ok:false,status:504,mime:"text/plain",error:"Timed out reading workspace file"});
      }
    },15000);
    pending[id]=function(reply){
      clearTimeout(timer);
      resolve(reply);
    };
    post({type:"readFile",requestId:id,href:href});
  });
}

if(typeof window.fetch==="function"){
  var origFetch=window.fetch.bind(window);
  window.fetch=function(input,init){
    var url=typeof input==="string"?input:(typeof URL!=="undefined"&&input instanceof URL?input.href:(input&&typeof input.url==="string"?input.url:String(input)));
    var method=(init&&init.method)||(input&&typeof input==="object"&&input.method)||"GET";
    var localHref=normalizeLocalHref(url);
    if(localHref===null)return origFetch(input,init);
    var upper=String(method).toUpperCase();
    if(upper!=="GET"&&upper!=="HEAD"){
      return Promise.resolve(new Response("Method Not Allowed",{status:405,statusText:"Method Not Allowed"}));
    }
    return requestLocalFile(localHref).then(function(reply){
      if(!reply.ok){
        return new Response(reply.error||"Not Found",{
          status:reply.status||404,
          statusText:reply.status===404?"Not Found":"Error",
          headers:{"Content-Type":"text/plain; charset=utf-8"}
        });
      }
      var body=upper==="HEAD"?null:base64ToBytes(reply.base64);
      return new Response(body,{
        status:reply.status||200,
        statusText:"OK",
        headers:{"Content-Type":reply.mime||"application/octet-stream"}
      });
    });
  };
}

if(typeof window.XMLHttpRequest==="function"){
  var OrigXHR=window.XMLHttpRequest;
  var origOpen=OrigXHR.prototype.open;
  var origSend=OrigXHR.prototype.send;
  var origGetHeader=OrigXHR.prototype.getResponseHeader;
  var origGetAllHeaders=OrigXHR.prototype.getAllResponseHeaders;

  OrigXHR.prototype.open=function(method,url,async){
    var localHref=normalizeLocalHref(typeof url==="string"?url:String(url));
    if(localHref!==null&&async!==false){
      this.__paseoLocal={method:String(method||"GET").toUpperCase(),href:localHref,mime:""};
      return;
    }
    this.__paseoLocal=null;
    return origOpen.apply(this,arguments);
  };

  OrigXHR.prototype.getResponseHeader=function(name){
    if(this.__paseoLocal){
      return String(name||"").toLowerCase()==="content-type"?(this.__paseoLocal.mime||null):null;
    }
    return origGetHeader.apply(this,arguments);
  };

  OrigXHR.prototype.getAllResponseHeaders=function(){
    if(this.__paseoLocal){
      return this.__paseoLocal.mime?"content-type: "+this.__paseoLocal.mime+"\\r\\n":"";
    }
    return origGetAllHeaders.apply(this,arguments);
  };

  OrigXHR.prototype.send=function(){
    var meta=this.__paseoLocal;
    if(!meta)return origSend.apply(this,arguments);
    var xhr=this;
    function setProp(k,v){
      try{Object.defineProperty(xhr,k,{configurable:true,value:v});}catch(_e){}
    }
    function emit(name){
      try{xhr.dispatchEvent(new Event(name));}catch(_e){}
    }
    if(meta.method!=="GET"&&meta.method!=="HEAD"){
      setProp("status",405);
      setProp("statusText","Method Not Allowed");
      setProp("readyState",4);
      emit("readystatechange");
      emit("load");
      emit("loadend");
      return;
    }
    requestLocalFile(meta.href).then(function(reply){
      var bytes=reply.ok&&meta.method!=="HEAD"?base64ToBytes(reply.base64):new Uint8Array(0);
      var text=reply.ok&&meta.method!=="HEAD"?new TextDecoder().decode(bytes):(reply.error||"");
      meta.mime=reply.mime||"application/octet-stream";
      setProp("status",reply.ok?(reply.status||200):(reply.status||404));
      setProp("statusText",reply.ok?"OK":"Not Found");
      var rt=xhr.responseType;
      var resp=text;
      if(rt==="arraybuffer")resp=bytes.buffer;
      else if(rt==="blob")resp=new Blob([bytes],{type:meta.mime});
      else if(rt==="json"){try{resp=JSON.parse(text);}catch(_e){resp=null;}}
      setProp("response",resp);
      if(!rt||rt==="text")setProp("responseText",text);
      setProp("readyState",4);
      emit("readystatechange");
      emit("load");
      emit("loadend");
    });
  };
}

function attachLinkNavigation(){
  window.addEventListener("click",function(ev){
    if(ev.defaultPrevented)return;
    if(ev.button!==0||ev.metaKey||ev.ctrlKey||ev.shiftKey||ev.altKey)return;
    var el=ev.target;
    if(el&&el.nodeType!==1)el=el.parentElement;
    while(el&&el.nodeType===1&&el.tagName!=="A"){el=el.parentElement;}
    if(!el||el.tagName!=="A")return;
    if(el.hasAttribute("download"))return;
    var target=(el.getAttribute("target")||"").trim().toLowerCase();
    if(target&&target!=="_self")return;
    var rawHref=el.getAttribute("href");
    if(!rawHref)return;
    var trimmed=rawHref.trim();
    if(!trimmed||trimmed.charAt(0)==="#"||trimmed.slice(0,2)==="//")return;
    if(/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed))return;
    ev.preventDefault();
    post({type:"navigate",href:trimmed});
  });
}
if(document.readyState==="loading"){
  document.addEventListener("DOMContentLoaded",attachLinkNavigation,{once:true});
}else{
  attachLinkNavigation();
}

var reportedCount=0;
var reportedKeys=Object.create(null);
function reportIssue(kind,message,source){
  if(reportedCount>=5)return;
  var key=kind+":"+(source||message);
  if(reportedKeys[key])return;
  reportedKeys[key]=true;
  reportedCount+=1;
  post({type:"runtimeIssue",kind:kind,message:message,source:source});
}
window.addEventListener("error",function(ev){
  var t=ev.target;
  if(t&&t!==window&&t.nodeType===1){
    var tag=t.tagName;
    if(tag==="SCRIPT"||tag==="LINK"){
      var url=t.src||t.href||"";
      if(url)reportIssue("resource","Failed to load "+url,url);
    }
    return;
  }
  if(ev.message){
    reportIssue("script",String(ev.message));
  }
},true);
window.addEventListener("unhandledrejection",function(ev){
  var reason=ev.reason;
  var msg=reason&&reason.message?String(reason.message):String(reason||"Unhandled promise rejection");
  reportIssue("script",msg);
});
})();`;

  return `<script>${scriptBody}</script>`;
}
