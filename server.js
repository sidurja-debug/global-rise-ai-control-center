const http = require("node:http");
const { spawn } = require("node:child_process");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { startFullWorkflow, getFullWorkflow } = require("./workflow");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const SUPABASE_URL = process.env.SUPABASE_URL || "https://kooendjxzvncpfcxwzkh.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_ghNRY9hvpdNccLRN2lC4-A_aatpZeqa";
const PUBLIC_ORIGIN = "https://global-rise-ai-dashboard-production.up.railway.app";
const MIME = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".png":"image/png", ".jpg":"image/jpeg", ".svg":"image/svg+xml", ".ico":"image/x-icon" };

function activeAIConfig() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) {
    return { provider:"cloudflare", cloudflareAccountId:process.env.CLOUDFLARE_ACCOUNT_ID, cloudflareApiToken:process.env.CLOUDFLARE_API_TOKEN, cloudflareModel:process.env.CLOUDFLARE_AI_MODEL || "@cf/zai-org/glm-4.7-flash", model:process.env.CLOUDFLARE_AI_MODEL || "@cf/zai-org/glm-4.7-flash" };
  }
  if (process.env.GEMINI_API_KEY) return { provider:"gemini", apiKey:process.env.GEMINI_API_KEY, model:MODEL };
  return null;
}

function send(res, status, body, type="application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control":"no-store", "x-content-type-options":"nosniff" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}
async function verifySupabaseMcpToken(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (!["RS256","ES256"].includes(header.alg) || !header.kid) return false;
    const issuer = SUPABASE_URL + "/auth/v1";
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== issuer || Number(claims.exp) <= now || Number(claims.nbf || 0) > now) return false;
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!(aud.includes(PUBLIC_ORIGIN + "/mcp") || (aud.includes("authenticated") && typeof claims.client_id === "string" && claims.client_id.length > 0)) || !claims.sub || !claims.client_id) return false;
    const jwksResponse = await fetch(issuer + "/.well-known/jwks.json", {headers:{"accept":"application/json"}});
    if (!jwksResponse.ok) return false;
    const jwks = await jwksResponse.json();
    const jwk = (jwks.keys || []).find(k => k.kid === header.kid && k.alg === header.alg);
    if (!jwk) return false;
    const key = require("node:crypto").createPublicKey({key:jwk,format:"jwk"});
    const data = Buffer.from(parts[0] + "." + parts[1]);
    const signature = Buffer.from(parts[2], "base64url");
    if (header.alg === "RS256") return require("node:crypto").verify("RSA-SHA256", data, key, signature);
    // JOSE ES256 signatures are fixed-width r||s; Node expects ASN.1 DER.
    const toDer = (raw) => {
      const integer = (v) => { let b=Buffer.from(v); while(b.length>1 && b[0]===0) b=b.subarray(1); if(b[0]&0x80)b=Buffer.concat([Buffer.from([0]),b]); return Buffer.concat([Buffer.from([2,b.length]),b]); };
      const r=integer(raw.subarray(0,32)), s=integer(raw.subarray(32,64));
      const body=Buffer.concat([r,s]); return Buffer.concat([Buffer.from([0x30,body.length]),body]);
    };
    return require("node:crypto").verify("sha256", data, {key,dsaEncoding:"der"}, toDer(signature));
  } catch { return false; }
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => { data += chunk; if (data.length > 600000) reject(new Error("Request too large (maximum 600 KB).")); });
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { reject(new Error("Invalid JSON")); } });
    req.on("error", reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
    return send(res, 200, { resource:PUBLIC_ORIGIN + "/mcp", authorization_servers:[SUPABASE_URL + "/auth/v1"], scopes_supported:["openid","email","profile"], bearer_methods_supported:["header"] });
  }
  // Stateless MCP Streamable HTTP endpoint. Supabase OAuth tokens are verified against Supabase Auth.
  if (url.pathname === "/mcp") {
    const expected = process.env.GLOBAL_RISE_ASSISTANT_TOKEN || "";
    const supplied = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const staticAuthorized = expected && supplied && expected.length === supplied.length &&
      require("node:crypto").timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
    const oauthAuthorized = !staticAuthorized && supplied ? await verifySupabaseMcpToken(supplied) : false;
    if (!staticAuthorized && !oauthAuthorized) {
      const challenge='Bearer resource_metadata="' + PUBLIC_ORIGIN + '/.well-known/oauth-protected-resource"';
      if (req.method === "POST") {
        try {
          const rpc = await readBody(req);
          if (rpc.jsonrpc === "2.0" && rpc.method === "tools/call") {
            return send(res, 200, { jsonrpc:"2.0", id:rpc.id ?? null, error:{ code:-32001, message:"OAuth authorization required.", _meta:{"mcp/www_authenticate":challenge} } });
          }
        } catch {}
      }
      res.writeHead(401, { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", "www-authenticate":challenge });
      return res.end(JSON.stringify({ error:"Unauthorized MCP endpoint. Sign in through the OAuth flow." }));
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type":"application/json; charset=utf-8", "cache-control":"no-store", "allow":"POST" });
      return res.end(JSON.stringify({ error:"MCP endpoint accepts POST requests only." }));
    }
    try {
      const rpc = await readBody(req);
      const id = rpc.id ?? null;
      const rpcResult = (result) => send(res, 200, { jsonrpc:"2.0", id, result });
      const rpcError = (code, message) => send(res, 200, { jsonrpc:"2.0", id, error:{ code, message } });
      if (rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") return rpcError(-32600, "Invalid JSON-RPC request.");
      if (rpc.method === "notifications/initialized" || rpc.method === "notifications/cancelled") {
        res.writeHead(202, { "cache-control":"no-store" }); return res.end();
      }
      if (rpc.method === "initialize") {
        return rpcResult({
          protocolVersion: rpc.params?.protocolVersion || "2025-03-26",
          capabilities:{ tools:{ listChanged:false } },
          serverInfo:{ name:"global-rise-ai", version:"1.0.0" },
          instructions:"Global Rise AI six-agent video workflow. Use run_video_workflow to start a job and get_workflow_status to check progress and retrieve completed agent outputs. Video rendering and YouTube publishing are not performed by this MCP tool."
        });
      }
      if (rpc.method === "ping") return rpcResult({});
      if (rpc.method === "tools/list") {
        return rpcResult({ tools:[
          { name:"run_video_workflow", description:"Start Global Rise AI's six-agent video production workflow: AI Manager, Global Research, Script Writer, Voice Studio, Video Studio and Publishing Desk. Returns a job ID; use get_workflow_status to follow progress. This prepares the production package but does not render or upload a video.", securitySchemes:[{type:"oauth2",scopes:["openid","email","profile"]}], inputSchema:{ type:"object", properties:{ topic:{type:"string",description:"Video topic"}, duration:{type:"number",description:"Target duration in minutes (1–60), default 8"}, audience:{type:"string",description:"Target audience"}, languages:{type:"string",description:"Language plan"}, language:{type:"string",description:"Primary narration language, e.g. Hindi or English"} }, required:["topic"], additionalProperties:false } },
          { name:"get_workflow_status", description:"Get status, progress, six-agent outputs and any error for a Global Rise AI workflow job.", securitySchemes:[{type:"oauth2",scopes:["openid","email","profile"]}], inputSchema:{ type:"object", properties:{ jobId:{type:"string",description:"Job ID returned by run_video_workflow"} }, required:["jobId"], additionalProperties:false } }
        ]});
      }
      if (rpc.method === "tools/call") {
        const name = String(rpc.params?.name || "");
        const args = rpc.params?.arguments || {};
        if (name === "run_video_workflow") {
          const aiConfig = activeAIConfig();
          if (!aiConfig) return rpcResult({ isError:true, content:[{type:"text",text:"Configure CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN or GEMINI_API_KEY in Railway Variables."}] });
          const started = startFullWorkflow({
            topic:String(args.topic || "").slice(0,1200),
            duration:Number(args.duration || 8),
            audience:String(args.audience || "Hindi-speaking viewers in India and worldwide").slice(0,500),
            languages:String(args.languages || "Hindi").slice(0,300),
            language:String(args.language || "Hindi").slice(0,40)
          }, aiConfig);
          return rpcResult({ content:[{type:"text",text:"Global Rise AI workflow accepted. Job ID: "+started.jobId+". Check progress with get_workflow_status."}], structuredContent:{ok:true,jobId:started.jobId,status:"queued"} });
        }
        if (name === "get_workflow_status") {
          const jobId = String(args.jobId || "");
          const job = getFullWorkflow(jobId);
          if (!job) return rpcResult({ isError:true, content:[{type:"text",text:"Workflow job not found or expired. Job records are retained temporarily in server memory."}] });
          return rpcResult({ content:[{type:"text",text:JSON.stringify(job)}], structuredContent:job });
        }
        return rpcError(-32602, "Unknown tool name.");
      }
      if (rpc.method === "resources/list") return rpcResult({ resources:[] });
      return rpcError(-32601, "Method not found.");
    } catch (err) {
      return send(res, 400, { jsonrpc:"2.0", id:null, error:{ code:-32700, message:err.message || "Invalid MCP request." } });
    }
  }
  if (req.method === "GET" && url.pathname === "/api/stock/search") {
    try {
      const q = String(url.searchParams.get("q") || "").slice(0,120);
      if (!q) return send(res, 400, { error:"Search topic is required." });
      const api = new URL("https://commons.wikimedia.org/w/api.php");
      api.search = new URLSearchParams({
        action:"query", generator:"search", gsrsearch:"filetype:video " + q,
        gsrnamespace:"6", gsrlimit:"12", prop:"imageinfo",
        iiprop:"url|extmetadata|size|mime", iiurlwidth:"640", format:"json", origin:"*"
      });
      const upstream = await fetch(api, {headers:{"user-agent":"GlobalRiseMediaStudio/1.0 (stock footage search)"}});
      if (!upstream.ok) return send(res, 502, {error:"Wikimedia Commons search is temporarily unavailable."});
      const data = await upstream.json();
      const pages = Object.values(data.query?.pages || {});
      const items = pages.map(p => {
        const info = p.imageinfo?.[0] || {}, meta = info.extmetadata || {};
        const license = meta.LicenseShortName?.value || "";
        const licenseUrl = meta.LicenseUrl?.value || "";
        const artist = (meta.Artist?.value || meta.Credit?.value || "").replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
        const reusable = /^(CC0|Public domain|CC BY 4\.0|CC BY-SA 4\.0|CC BY 3\.0|CC BY-SA 3\.0)$/i.test(license);
        return {title:p.title, fileUrl:info.url, pageUrl:info.descriptionurl, mime:info.mime, width:info.width, height:info.height, size:info.size, license, licenseUrl, artist, reusable};
      }).filter(x => x.fileUrl && /^video\/(webm|ogg|mp4)/i.test(x.mime || "") && x.reusable && x.size < 180000000);
      return send(res, 200, {ok:true, provider:"Wikimedia Commons", items});
    } catch (err) { return send(res, 502, {error:err.message || "Stock search failed."}); }
  }
  if (req.method === "GET" && url.pathname === "/api/stock/file") {
    try {
      const target = new URL(String(url.searchParams.get("url") || ""));
      if (target.hostname !== "upload.wikimedia.org" || target.protocol !== "https:") return send(res, 400, {error:"Only Wikimedia Commons media URLs are allowed."});
      const upstream = await fetch(target, {headers:{"user-agent":"GlobalRiseMediaStudio/1.0"}});
      if (!upstream.ok || !upstream.body) return send(res, 502, {error:"Stock video download failed."});
      const type = upstream.headers.get("content-type") || "video/webm";
      const length = Number(upstream.headers.get("content-length") || 0);
      if (length > 180000000) return send(res, 413, {error:"This clip is too large for automatic import."});
      res.writeHead(200, {"content-type":type,"cache-control":"no-store","x-content-type-options":"nosniff"});
      for await (const chunk of upstream.body) res.write(chunk);
      return res.end();
    } catch (err) { return send(res, 502, {error:err.message || "Stock video download failed."}); }
  }

  if (req.method === "GET" && url.pathname === "/api/topic-ideas") {
    if (!activeAIConfig()) return send(res, 503, {error:"AI provider configure नहीं है। Railway में Cloudflare Workers AI या Gemini credentials जाँचें।"});
    try {
      const feeds = [
        "https://news.google.com/rss/search?q=(AI+OR+technology+OR+business+OR+science)+when:7d&hl=en-US&gl=US&ceid=US:en",
        "https://news.google.com/rss/search?q=(AI+OR+technology+OR+business+OR+science)+when:7d&hl=en-IN&gl=IN&ceid=IN:en",
        "https://news.google.com/rss/search?q=(inteligencia+artificial+OR+tecnologia+OR+negocios)+when:7d&hl=es-419&gl=MX&ceid=MX:es"
      ];
      // A slow regional RSS feed must not fail the entire topic search.
      const settledFeeds = await Promise.allSettled(feeds.map(async feedUrl => {
        const controller = new AbortController(); const timer = setTimeout(()=>controller.abort(),7000);
        try {
          const r = await fetch(feedUrl,{signal:controller.signal,headers:{"user-agent":"GlobalRiseMediaTopicResearch/1.0"}});
          if(!r.ok) return "";
          return await r.text();
        } finally { clearTimeout(timer); }
      }));
      const responses = settledFeeds.map(x => x.status === "fulfilled" ? x.value : "");
      const decode = s => s.replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#39;|&apos;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n)));
      const tag = (xml,name) => { const m=xml.match(new RegExp("<"+name+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+name+">","i")); return m?decode(m[1].replace(/<!\[CDATA\[|\]\]>/g,"").replace(/<[^>]+>/g," ").trim()):""; };
      const headlines=[];
      for (const xml of responses) {
        for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
          const item=match[1], title=tag(item,"title"), url=tag(item,"link"), published=tag(item,"pubDate"), source=tag(item,"source");
          if(title && /^https:\/\//i.test(url) && !headlines.some(x=>x.title===title)) headlines.push({title,url,published,source});
        }
      }
      if(!headlines.length) return send(res,502,{error:"Live news headlines अभी उपलब्ध नहीं हैं। थोड़ी देर बाद फिर कोशिश करें।"});
      const shortlist=headlines.slice(0,45);
      const prompt = "You are Global Rise Media's Topic Research Agent. Use ONLY these current news RSS headlines as trend evidence. Select five useful, engaging, globally relevant video topics for a broad audience (USA, UK, Canada, Australia, Europe, Middle East, India, Africa and Latin America). Prefer topics with practical value, broad interest and enough evidence; avoid sensationalism and duplicate angles. Do not invent facts or claim a trend is proven beyond the supplied headlines. Return ONLY valid JSON: {\"ideas\":[{\"title\":\"video topic in simple Hindi\",\"why\":\"why this is timely, grounded in headlines\",\"angle\":\"specific practical video angle\",\"sourceIndexes\":[0,1]}]}. Use 2-4 sourceIndexes per idea, referencing exact zero-based indexes from the list.\nHEADLINES:\n"+shortlist.map((x,i)=>i+". "+x.title+" | "+x.source+" | "+x.published).join("\n");
      const aiConfig=activeAIConfig();
      if(!aiConfig) return send(res,503,{error:"Cloudflare Workers AI या Gemini credentials Railway में configure नहीं हैं।"});
      let response,data,raw="";
      if(aiConfig.provider==="cloudflare") {
        const modelPath=String(aiConfig.cloudflareModel).split("/").map(encodeURIComponent).join("/");
        response=await fetch("https://api.cloudflare.com/client/v4/accounts/"+encodeURIComponent(aiConfig.cloudflareAccountId)+"/ai/run/"+modelPath,{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+aiConfig.cloudflareApiToken},body:JSON.stringify({messages:[{role:"system",content:"Return only valid JSON matching the requested schema. Do not include markdown."},{role:"user",content:prompt}],max_completion_tokens:1800,temperature:0.35,chat_template_kwargs:{enable_thinking:false,clear_thinking:true}})});
        data=await response.json();
        if(!response.ok||data.success===false) return send(res,response.status,{error:data.errors?.map(x=>x.message).join("; ")||data.error||"Cloudflare topic research failed."});
        const result=data.result||{}, choice=result.choices?.[0]||data.choices?.[0]||{};
        raw=String(result.response||result.output||choice.message?.content||choice.text||result.generated_text||data.response||data.output||"").trim();
        if(!raw) return send(res,502,{error:"Cloudflare topic research returned no text. Response fields: "+Object.keys(data||{}).join(",")+"; result fields: "+Object.keys(result||{}).join(",")});
      } else {
        response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(aiConfig.model)+":generateContent",{method:"POST",headers:{"content-type":"application/json","x-goog-api-key":aiConfig.apiKey},body:JSON.stringify({contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{temperature:0.35,maxOutputTokens:2500,responseMimeType:"application/json"}})});
        data=await response.json();
        if(!response.ok) return send(res,response.status,{error:data.error?.message||"Topic research AI failed."});
        raw=(data.candidates?.[0]?.content?.parts||[]).map(p=>p.text||"").join("").trim();
      }
      raw=raw.replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,"");
      const parsed=JSON.parse(raw);
      const ideas=(parsed.ideas||[]).slice(0,5).map(x=>({title:String(x.title||"").slice(0,220),why:String(x.why||"").slice(0,600),angle:String(x.angle||"").slice(0,400),sources:(Array.isArray(x.sourceIndexes)?x.sourceIndexes:[]).filter(i=>Number.isInteger(i)&&i>=0&&i<shortlist.length).slice(0,4).map(i=>({title:shortlist[i].title,url:shortlist[i].url,source:shortlist[i].source}))})).filter(x=>x.title);
      return send(res,200,{ok:true,ideas,headlineCount:shortlist.length,checkedAt:new Date().toISOString()});
    } catch(err) { return send(res,502,{error:err.name==="AbortError"?"समाचार स्रोत से जवाब आने में समय लगा। फिर कोशिश करें।":err.message||"Topic research failed."}); }
  }
  const GLOBAL_RISE_VOICES = [
    {id:"JBFqnCBsd6RMkjVDRZzb",name:"George — पुरुष आवाज़",labels:{accent:"British",gender:"male",use_case:"narration"}},
    {id:"21m00Tcm4TlvDq8ikWAM",name:"Rachel — महिला आवाज़",labels:{accent:"American",gender:"female",use_case:"narration"}}
  ];
  if (req.method === "GET" && url.pathname === "/api/voice-options") {
    return send(res,200,{ok:true,voices:GLOBAL_RISE_VOICES,source:"ElevenLabs premade voices",note:"Male and female premade voices; Library voices are not used."});
  }
  if (req.method === "POST" && url.pathname === "/api/free/voice") {
    try {
      const body=await readBody(req);
      const text=String(body.text||"").trim().slice(0,10000);
      const voiceId=String(body.voiceId||GLOBAL_RISE_VOICES[0].id);
      if(!text) return send(res,400,{error:"Narration text is required."});
      if(!GLOBAL_RISE_VOICES.some(v=>v.id===voiceId)) return send(res,400,{error:"कृपया सूची से पुरुष या महिला आवाज़ चुनें।"});
      if(!process.env.ELEVENLABS_API_KEY) return send(res,503,{error:"Natural voice service is not configured."});
      const response=await fetch("https://api.elevenlabs.io/v1/text-to-speech/"+encodeURIComponent(voiceId)+"?output_format=mp3_44100_128",{
        method:"POST",
        headers:{"xi-api-key":process.env.ELEVENLABS_API_KEY,"content-type":"application/json","accept":"audio/mpeg"},
        body:JSON.stringify({text,model_id:"eleven_multilingual_v2",voice_settings:{stability:0.48,similarity_boost:0.82,style:0.25,use_speaker_boost:true}})
      });
      if(!response.ok){const raw=(await response.text()).slice(0,500);let detail=raw;try{const parsed=JSON.parse(raw);detail=parsed.detail?.message||parsed.detail?.type||parsed.detail||raw;}catch{}return send(res,response.status,{error:"ElevenLabs narration failed: "+String(detail)});}
      const audio=Buffer.from(await response.arrayBuffer());
      res.writeHead(200,{"content-type":"audio/mpeg","content-disposition":'attachment; filename="global-rise-natural-narration.mp3"',"cache-control":"no-store"});
      return res.end(audio);
    } catch(e) { return send(res,502,{error:e.message||"Natural voice generation failed."}); }
  }
  if (req.method === "POST" && url.pathname === "/api/free/voice/multi") {
    try {
      const body = await readBody(req);
      const allowed = new Set(["JBFqnCBsd6RMkjVDRZzb", "21m00Tcm4TlvDq8ikWAM"]);
      const segments = Array.isArray(body.segments) ? body.segments.slice(0, 40) : [];
      const totalChars = segments.reduce((sum, item) => sum + String(item?.text || "").length, 0);
      if (!segments.length) return send(res,400,{error:"At least one voice segment is required."});
      if (totalChars > 10000 || segments.some(item => !String(item?.text || "").trim() || String(item.text).length > 4000 || !allowed.has(String(item.voiceId || "")))) {
        return send(res,400,{error:"Voice segments are invalid. Use George/Rachel voice IDs and keep total narration under 10,000 characters."});
      }
      if (!process.env.ELEVENLABS_API_KEY) return send(res,503,{error:"ElevenLabs API key is not configured."});
      const audioParts = [];
      for (const segment of segments) {
        const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(segment.voiceId) + "?output_format=mp3_44100_128", {
          method:"POST",
          headers:{"xi-api-key":process.env.ELEVENLABS_API_KEY,"content-type":"application/json","accept":"audio/mpeg"},
          body:JSON.stringify({text:String(segment.text).trim(),model_id:"eleven_multilingual_v2",voice_settings:{stability:0.48,similarity_boost:0.82,style:0.25,use_speaker_boost:true}})
        });
        if (!response.ok) {
          const raw = (await response.text()).slice(0,500);
          let detail = raw;
          try { const parsed=JSON.parse(raw); detail=parsed.detail?.message||parsed.detail?.type||parsed.detail||raw; } catch {}
          return send(res,response.status,{error:"ElevenLabs multi-voice narration failed: "+String(detail)});
        }
        audioParts.push(Buffer.from(await response.arrayBuffer()));
      }
      const audio = Buffer.concat(audioParts);
      res.writeHead(200,{"content-type":"audio/mpeg","content-disposition":'attachment; filename="global-rise-multivoice-narration.mp3"',"cache-control":"no-store","x-audio-segments":String(segments.length)});
      return res.end(audio);
    } catch (e) { return send(res,502,{error:e.message||"Multi-voice narration failed."}); }
  }
  if (req.method === "GET" && url.pathname === "/api/stock-footage") {
    try {
      const query=String(url.searchParams.get("q")||"").trim().slice(0,120);
      if(!query) return send(res,400,{error:"Search query is required."});
      const api=new URL("https://commons.wikimedia.org/w/api.php");
      api.searchParams.set("action","query");api.searchParams.set("format","json");
      api.searchParams.set("generator","search");api.searchParams.set("gsrsearch","filetype:video "+query);
      api.searchParams.set("gsrnamespace","6");api.searchParams.set("gsrlimit","8");
      api.searchParams.set("prop","imageinfo");api.searchParams.set("iiprop","url|mime|size");
      const response=await fetch(api,{headers:{"user-agent":"GlobalRiseAI/1.0 (video-studio; contact: support@globalrise.media)"}});
      if(!response.ok) return send(res,502,{error:"Stock footage search is temporarily unavailable."});
      const data=await response.json();
      const pages=Object.values(data.query?.pages||{});
      const clips=pages.map(p=>({title:p.title,url:p.imageinfo?.[0]?.url,mime:p.imageinfo?.[0]?.mime,size:p.imageinfo?.[0]?.size}))
        .filter(x=>x.url&&/^video\/(mp4|webm|ogg)$/.test(x.mime||"")&&/^https:\/\/upload\.wikimedia\.org\//.test(x.url))
        .map(x=>({...x,proxy:"/api/stock-footage/clip?url="+encodeURIComponent(x.url)}));
      return send(res,200,{ok:true,clips,source:"Wikimedia Commons",licenseNote:"Check each file's license and attribution on its Commons file page before publishing."});
    } catch(e) { return send(res,502,{error:"Stock footage search failed: "+e.message}); }
  }
  if (req.method === "GET" && url.pathname === "/api/stock-footage/clip") {
    try {
      const raw=url.searchParams.get("url")||"", clipUrl=new URL(raw);
      if(clipUrl.protocol!=="https:"||clipUrl.hostname!=="upload.wikimedia.org"||! /\.(mp4|webm|ogv)$/i.test(clipUrl.pathname)) return send(res,400,{error:"Unsupported footage URL."});
      const upstream=await fetch(clipUrl,{headers:{range:req.headers.range||""}});
      if(!upstream.ok&&upstream.status!==206) return send(res,502,{error:"Footage source could not be loaded."});
      const headers={"content-type":upstream.headers.get("content-type")||"video/webm","cache-control":"public, max-age=3600","access-control-allow-origin":"*","accept-ranges":"bytes"};
      const range=upstream.headers.get("content-range");if(range)headers["content-range"]=range;
      const length=upstream.headers.get("content-length");if(length)headers["content-length"]=length;
      const bytes=Buffer.from(await upstream.arrayBuffer());res.writeHead(upstream.status,headers);return res.end(bytes);
    } catch(e) { return send(res,502,{error:"Footage proxy failed: "+e.message}); }
  }
  if (req.method === "POST" && url.pathname === "/api/free/music") {
    const out=path.join(os.tmpdir(),"gr-music-"+randomUUID()+".wav");
    const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-f","lavfi","-i","sine=frequency=110:duration=180","-f","lavfi","-i","sine=frequency=164.81:duration=180","-filter_complex","[0:a]lowpass=f=180,volume=0.035[a];[1:a]lowpass=f=260,volume=0.018[b];[a][b]amix=inputs=2,afade=t=in:st=0:d=4,afade=t=out:st=170:d=10","-ac","2","-ar","44100",out]);
    let err=""; child.stderr.on("data",d=>err+=d.toString());
    child.on("error",e=>send(res,503,{error:"FFmpeg unavailable: "+e.message}));
    child.on("close",code=>{
      if(code!==0) return send(res,500,{error:"Music generation failed: "+err.slice(0,300)});
      res.writeHead(200,{"content-type":"audio/wav","content-disposition":'attachment; filename="global-rise-original-ambient.wav"',"cache-control":"no-store"});
      const stream=fs.createReadStream(out);stream.pipe(res);stream.on("close",()=>fs.unlink(out,()=>{}));
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/free/mp4") {
    const input=path.join(os.tmpdir(),"gr-in-"+randomUUID()+".webm"), output=path.join(os.tmpdir(),"gr-out-"+randomUUID()+".mp4");
    let size=0, failed=false; const ws=fs.createWriteStream(input);
    req.on("data",chunk=>{size+=chunk.length;if(size>180*1024*1024&&!failed){failed=true;ws.destroy();send(res,413,{error:"Video exceeds 180 MB conversion limit."});req.destroy();}});
    req.on("error",()=>{fs.unlink(input,()=>{});});
    req.on("end",()=>{
      if(failed)return;
      ws.end(async()=>{
        const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-y","-i",input,"-c:v","libx264","-preset","veryfast","-crf","23","-pix_fmt","yuv420p","-c:a","aac","-b:a","160k","-movflags","+faststart",output]);
        let err="";child.stderr.on("data",d=>err+=d.toString());
        child.on("error",e=>{send(res,503,{error:"FFmpeg unavailable: "+e.message});fs.unlink(input,()=>{});});
        child.on("close",code=>{
          fs.unlink(input,()=>{});
          if(code!==0){fs.unlink(output,()=>{});return send(res,500,{error:"MP4 conversion failed: "+err.slice(0,500)});}
          res.writeHead(200,{"content-type":"video/mp4","content-disposition":'attachment; filename="global-rise-documentary.mp4"',"cache-control":"no-store"});
          const stream=fs.createReadStream(output);stream.pipe(res);stream.on("close",()=>fs.unlink(output,()=>{}));
        });
      });
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    const aiConfig = activeAIConfig();
    return send(res, 200, { ok:true, provider:aiConfig?.provider === "cloudflare" ? "Cloudflare Workers AI" : aiConfig?.provider === "gemini" ? "Google Gemini API" : "Not configured", model:aiConfig?.model || null, configured:!!aiConfig, cloudflareConfigured:!!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN), geminiConfigured:!!process.env.GEMINI_API_KEY });
  }
  if (req.method === "GET" && url.pathname === "/api/integrations") {
    const integrations = [
      { id:"cloudflare-ai", name:"Cloudflare Workers AI", connected:!!(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN), requirement:"CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN", model:process.env.CLOUDFLARE_AI_MODEL || "@cf/zai-org/glm-4.7-flash" },
      { id:"gemini", name:"Gemini AI Agents (fallback)", connected:!!process.env.GEMINI_API_KEY, requirement:"GEMINI_API_KEY" },
      { id:"elevenlabs", name:"ElevenLabs Natural Voice", connected:!!process.env.ELEVENLABS_API_KEY, requirement:"ELEVENLABS_API_KEY" },
      { id:"runway", name:"Runway Video", connected:!!process.env.RUNWAY_API_KEY, requirement:"RUNWAY_API_KEY" },
      { id:"fal", name:"fal.ai Cinematic Video (paid — disabled)", connected:false, requirement:"Disabled in zero-cost mode" },
      { id:"descript", name:"Descript Editing", connected:!!process.env.DESCRIPT_API_KEY, requirement:"DESCRIPT_API_KEY" },
      { id:"youtube", name:"YouTube Publishing", connected:!!(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET && process.env.YOUTUBE_REFRESH_TOKEN), requirement:"YOUTUBE_CLIENT_ID + YOUTUBE_CLIENT_SECRET + YOUTUBE_REFRESH_TOKEN" }
    ];
    return send(res, 200, { ok:true, integrations, note:"Readiness only; no generation or publishing is started." });
  }
  if (url.pathname.startsWith("/api/fal/video")) return send(res, 410, { error:"Cinematic paid video generation is disabled in Global Rise Free Mode." });
  if (req.method === "GET" && url.pathname === "/api/self-test") {
    if (!process.env.GEMINI_API_KEY) return send(res, 503, { ok:false, error:"GEMINI_API_KEY is missing" });
    try {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(MODEL) + ":generateContent", {
        method:"POST",
        headers:{ "content-type":"application/json", "x-goog-api-key":process.env.GEMINI_API_KEY },
        body:JSON.stringify({ contents:[{role:"user",parts:[{text:"Reply with exactly: GLOBAL RISE GEMINI TEST OK"}]}], generationConfig:{ maxOutputTokens:32 } })
      });
      const data = await response.json();
      if (!response.ok) return send(res, response.status, { ok:false, model:MODEL, error:data.error?.message || "Gemini API request failed", providerCode:data.error?.status || null });
      const output = (data.candidates?.[0]?.content?.parts || []).map(p=>p.text || "").join("").trim();
      if (!output) return send(res, 502, { ok:false, model:MODEL, error:"Gemini returned no text. Check model access and API response format.", tested:false });
      console.log("Gemini self-test succeeded for model " + MODEL);
      return send(res, 200, { ok:true, model:MODEL, response:output, tested:true });
    } catch (err) { return send(res, 500, { ok:false, error:err.message || "Self-test failed" }); }
  }
  if (req.method === "GET" && url.pathname === "/api/youtube/status") {
    const configured=!!(process.env.YOUTUBE_CLIENT_ID&&process.env.YOUTUBE_CLIENT_SECRET&&process.env.YOUTUBE_REFRESH_TOKEN);
    return send(res,200,{configured,channelReady:configured,message:configured?"YouTube credentials configured.":"Google OAuth credentials and refresh token are required in Railway Variables."});
  }
  if (req.method === "POST" && url.pathname === "/api/youtube/upload") {
    const {YOUTUBE_CLIENT_ID:id,YOUTUBE_CLIENT_SECRET:secret,YOUTUBE_REFRESH_TOKEN:refresh}=process.env;
    if(!id||!secret||!refresh)return send(res,503,{error:"YouTube connection is not configured. Add YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and YOUTUBE_REFRESH_TOKEN in Railway Variables first."});
    const title=String(req.headers["x-video-title"]||"Global Rise Media").slice(0,100);
    const description=String(req.headers["x-video-description"]||"").slice(0,5000);
    const tags=String(req.headers["x-video-tags"]||"").split(",").map(x=>x.trim()).filter(Boolean).slice(0,30);
    const privacy=String(req.headers["x-video-privacy"]||"private");
    if(!["private","unlisted","public"].includes(privacy))return send(res,400,{error:"Invalid privacy setting."});
    try{
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>200*1024*1024)throw new Error("Video exceeds the 200 MB upload limit.");chunks.push(chunk);}
      const video=Buffer.concat(chunks);
      if(!video.length)return send(res,400,{error:"MP4 video file is missing."});
      const tokenResponse=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:id,client_secret:secret,refresh_token:refresh,grant_type:"refresh_token"})});
      const tokenData=await tokenResponse.json();
      if(!tokenResponse.ok||!tokenData.access_token)return send(res,502,{error:tokenData.error_description||tokenData.error||"Google authorization failed. Reconnect YouTube."});
      const init=await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",{method:"POST",headers:{authorization:"Bearer "+tokenData.access_token,"content-type":"application/json; charset=UTF-8","x-upload-content-type":"video/mp4","x-upload-content-length":String(video.length)},body:JSON.stringify({snippet:{title,description,tags,categoryId:"22"},status:{privacyStatus:privacy,selfDeclaredMadeForKids:false}})});
      if(!init.ok)return send(res,502,{error:"YouTube upload could not start: "+(await init.text()).slice(0,500)});
      const uploadUrl=init.headers.get("location");
      if(!uploadUrl)return send(res,502,{error:"YouTube did not return an upload URL."});
      const uploaded=await fetch(uploadUrl,{method:"PUT",headers:{"content-type":"video/mp4","content-length":String(video.length)},body:video});
      const result=await uploaded.json().catch(()=>({}));
      if(!uploaded.ok)return send(res,502,{error:result.error?.message||"YouTube video upload failed."});
      return send(res,200,{ok:true,videoId:result.id,url:"https://www.youtube.com/watch?v="+result.id,privacy});
    }catch(err){return send(res,err.message.includes("200 MB")?413:500,{error:err.message||"YouTube upload failed."});}
  }
  if (req.method === "POST" && url.pathname === "/api/voiceover") {
    try {
      const body=await readBody(req);
      const text=String(body.text||"").trim().slice(0,10000);
      const voiceId=String(body.voiceId||GLOBAL_RISE_VOICES[0].id);
      if(!text) return send(res,400,{error:"Narration text is required."});
      if(!GLOBAL_RISE_VOICES.some(v=>v.id===voiceId)) return send(res,400,{error:"कृपया सूची से पुरुष या महिला आवाज़ चुनें।"});
      if(!process.env.ELEVENLABS_API_KEY) return send(res,503,{error:"Natural voice service is not configured. Add ELEVENLABS_API_KEY in Railway Variables."});
      const response=await fetch("https://api.elevenlabs.io/v1/text-to-speech/"+encodeURIComponent(voiceId)+"?output_format=mp3_44100_128",{
        method:"POST",
        headers:{"xi-api-key":process.env.ELEVENLABS_API_KEY,"content-type":"application/json","accept":"audio/mpeg"},
        body:JSON.stringify({text,model_id:"eleven_multilingual_v2",voice_settings:{stability:0.48,similarity_boost:0.82,style:0.25,use_speaker_boost:true}})
      });
      if(!response.ok){const raw=(await response.text()).slice(0,500);let detail=raw;try{const parsed=JSON.parse(raw);detail=parsed.detail?.message||parsed.detail?.type||parsed.detail||raw;}catch{}return send(res,response.status,{error:"Natural narration failed: "+String(detail)});}
      const audio=Buffer.from(await response.arrayBuffer());
      res.writeHead(200,{"content-type":"audio/mpeg","content-disposition":'attachment; filename="global-rise-natural-narration.mp3"',"cache-control":"no-store"});
      return res.end(audio);
    } catch(e) { return send(res,502,{error:e.message||"Natural voice generation failed."}); }
  }
  if (req.method === "POST" && url.pathname === "/api/generate") {
    if (!process.env.GEMINI_API_KEY) return send(res, 503, { error:"Gemini API key is not configured yet. Add GEMINI_API_KEY in Railway Variables." });
    try {
      const body = await readBody(req);
      const prompt = String(body.prompt || "").trim();
      const agent = String(body.agent || "AI Manager").slice(0,80);
      if (!prompt) return send(res, 400, { error:"Please enter a task or topic." });
      if (prompt.length > 12000) return send(res, 413, { error:"Prompt is too long (maximum 12,000 characters)." });
      const instructions = {
        "AI Manager":"Coordinate the Global Rise Media workflow. Return an actionable plan, assign the next tasks to the six agents, and flag approvals needed.",
        "Global Research":"Research assistant. Separate verified facts from uncertainty. Never invent sources, URLs, quotes, dates or statistics. If source links are not supplied and web access is unavailable, clearly say independent verification is required.",
        "Script Writer":"Write accurate, engaging video scripts for international audiences. Include hook, narration, scene/visual cues, title and description. Do not fabricate facts.",
        "Voice Studio":"Prepare narration direction, pronunciation guide, pacing and multilingual voiceover text. Do not claim to create audio files.",
        "Video Studio":"Prepare scene-by-scene editing plan, shot list, captions, thumbnail text and production instructions. Do not claim to render video.",
        "Publishing Desk":"Prepare platform metadata, chapters, tags, regional language versions and a publishing checklist. Never publish or upload; owner approval is required."
      };
      const system = "You are " + agent + " for Global Rise Media and the future Global Rise Play OTT brand. " + (instructions[agent] || instructions["AI Manager"]) + " Be concise, practical and transparent about limitations. Output in the language requested by the user; otherwise use simple Hindi guidance with English deliverables when appropriate. Public publishing always requires explicit owner approval.";
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(MODEL) + ":generateContent", {
        method:"POST",
        headers:{ "content-type":"application/json", "x-goog-api-key":process.env.GEMINI_API_KEY },
        body:JSON.stringify({ systemInstruction:{ parts:[{text:system}] }, contents:[{role:"user",parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens:4096 } })
      });
      const data = await response.json();
      if (!response.ok) return send(res, response.status, { error:data.error?.message || "Gemini API request failed", providerCode:data.error?.status || null });
      const output = (data.candidates?.[0]?.content?.parts || []).map(p=>p.text || "").join("\n").trim();
      return send(res, 200, { ok:true, agent, model:MODEL, output, usage:data.usageMetadata || null });
    } catch (err) { return send(res, 500, { error:err.message || "Server error" }); }
  }
  // Authenticated assistant bridge: lets an authorized orchestration client start the native six-agent workflow.
  if (req.method === "POST" && url.pathname === "/api/assistant/run") {
    const expected = process.env.GLOBAL_RISE_ASSISTANT_TOKEN || "";
    const supplied = String(req.headers.authorization || "").replace(/^Bearer\\s+/i, "");
    if (!expected || !supplied || expected.length !== supplied.length || !require("node:crypto").timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))) {
      return send(res, 401, { error:"Unauthorized assistant bridge." });
    }
    const aiConfig = activeAIConfig();
    if (!aiConfig) return send(res, 503, { error:"Configure Cloudflare Workers AI or Gemini credentials in Railway Variables." });
    try {
      const body = await readBody(req);
      const result = startFullWorkflow({
        topic: String(body.topic || "AI कैसे दुनिया बदल रहा है और आम इंसान इससे क्या सीखकर फायदा उठा सकता है?").slice(0,1200),
        duration: Number(body.duration || 8),
        audience: String(body.audience || "Hindi-speaking viewers in India and worldwide").slice(0,500),
        languages: String(body.languages || "Hindi").slice(0,300)
      }, aiConfig);
      return send(res, 202, { ok:true, accepted:true, jobId:result.jobId, statusUrl:"/api/full-workflow/" + result.jobId, message:"Assistant bridge accepted the native six-agent workflow." });
    } catch (err) { return send(res, err.status || 400, { error:err.message || "Assistant workflow request failed." }); }
  }
  if (req.method === "POST" && url.pathname === "/api/full-workflow") {
    const aiConfig = activeAIConfig();
    if (!aiConfig) return send(res, 503, { error:"Configure Cloudflare Workers AI or Gemini credentials in Railway Variables." });
    try {
      const body = await readBody(req);
      const result = startFullWorkflow(body, aiConfig);
      return send(res, 202, { ok:true, accepted:true, jobId:result.jobId, statusUrl:"/api/full-workflow/" + result.jobId, message:"Six-agent workflow accepted. Poll statusUrl for progress." });
    } catch (err) {
      return send(res, err.status || 400, { error:err.message || "Invalid workflow request." });
    }
  }
  const workflowMatch = url.pathname.match(/^\/api\/full-workflow\/([0-9a-f-]{36})$/i);
  if (req.method === "GET" && workflowMatch) {
    const job = getFullWorkflow(workflowMatch[1]);
    if (!job) return send(res, 404, { error:"Workflow job not found or expired." });
    return send(res, 200, job);
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error:"Method not allowed" });
  let pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  if (pathname === "/oauth/consent") pathname = "/oauth-consent.html";
  const target = path.resolve(ROOT, "." + pathname);
  if (!target.startsWith(ROOT + path.sep) && target !== path.join(ROOT,"index.html")) return send(res, 403, {error:"Forbidden"});
  fs.readFile(target, "utf8", (err, content) => {
    if (err) return send(res, 404, "Not found", "text/plain; charset=utf-8");
    if (target.endsWith("index.html")) {
      const widget = `
<section class="panel" id="geminiAgentPanel" style="margin-top:22px">
 <h2>Gemini AI — Live Agent Console</h2>
 <p>Google Gemini Free Tier के साथ छह एजेंटों को काम दें। API key केवल Railway server पर रहती है, ब्राउज़र या GitHub में नहीं।</p>
 <div class="field"><label for="gemAgent">Choose agent</label><select id="gemAgent"><option>AI Manager</option><option>Global Research</option><option>Script Writer</option><option>Voice Studio</option><option>Video Studio</option><option>Publishing Desk</option></select></div>
 <div class="field"><label for="gemPrompt">Task / topic</label><textarea id="gemPrompt" placeholder="उदाहरण: भारत में AI शिक्षा पर 6 मिनट की वीडियो स्क्रिप्ट बनाओ। तथ्य न गढ़ना।"></textarea></div>
 <button id="gemRun" type="button">Run Gemini Agent</button>
 <div class="field"><label>Agent response</label><div id="gemOutput" class="result" aria-live="polite">Gemini agent response will appear here.</div></div>
 <div id="gemStatus" class="status" aria-live="polite">Checking Gemini connection…</div>
 <hr style="border-color:#26364d;margin:22px 0">
 <h2>Run all six agents — one production job</h2>
 <p class="foot"><strong>स्पष्ट स्थिति:</strong> अब छह एजेंट अलग-अलग Gemini चरणों में काम करते हैं और अपने-अपने परिणाम अगले चरण को देते हैं। वे अभी एक ही backend में orchestrated हैं, अलग-अलग स्वतंत्र सेवाएँ नहीं। Backend Gemini API के <code>generateContent</code> endpoint का उपयोग करता है; Google के आधिकारिक JavaScript दस्तावेज़ में यह API method समर्थित है।</p>
 <p>Topic, audience और languages चुनें। छह चरणों में production package बनेगा। Live web fact-check, AI audio/video rendering और YouTube publishing अभी जुड़े नहीं हैं।</p>
 <div class="field"><label for="grAllTopic">Production topic</label><textarea id="grAllTopic" placeholder="Example: How AI is changing education around the world"></textarea></div>
 <div class="field"><label for="grAllAudience">Target audience</label><input id="grAllAudience" value="USA, UK, Canada, Australia, Europe, Middle East, India, Africa, Latin America"></div>\n <div class="field"><label for="grAllLanguages">Language plan</label><input id="grAllLanguages" value="English master, Hindi guidance, Spanish, Arabic, French, Portuguese"></div>\n <div class="field"><label for="grAllDuration">Video duration (15–60 minutes)</label><select id="grAllDuration"><option value="15" selected>15 minutes</option><option value="20">20 minutes</option><option value="25">25 minutes</option><option value="30">30 minutes</option><option value="40">40 minutes</option><option value="45">45 minutes</option><option value="50">50 minutes</option><option value="60">60 minutes</option></select></div>
 <button id="grRunAll" type="button">Run all 6 agents</button>
 <div class="field"><label>Complete six-agent output</label><div id="grAllOutput" class="result" aria-live="polite">Your complete production package will appear here.</div></div>
 <button id="grAllDownload" type="button" style="display:none">Download production package</button>
 <div id="grAllStatus" class="status" aria-live="polite"></div> <p class="foot">15–60 minute scripts target about 145 spoken words/minute. Long scripts may take longer and are subject to Gemini output limits. Audio generation requires an ElevenLabs API key configured securely in Railway; usage may be paid.</p>
 <hr style="border-color:#26364d;margin:22px 0">
 <h2>Voice Studio — Professional Long-form Narration</h2>
 <p>ElevenLabs v4 expressive narration. Designed for 15–60 minute voiceovers; long-form limit 100,000 characters. Generation requires your ElevenLabs API key and voice ID in secure Railway variables. Paid usage may apply.</p>
 <div class="field"><label for="grVoiceId">Choose narrator voice</label><select id="grVoiceId"><option value="">Choose a saved voice</option><option value="iWNf11sz1GrUE4ppxTOL">Voice 1</option><option value="zmh5xhBvMzqR4ZlXgcgL">Voice 2</option><option value="hpp4J3VqNfWAUOO0d1Us">Voice 3</option><option value="7qBNUtXRGP0jPi0H4r8k">Voice 4</option></select><p class="foot">Choose one of your saved ElevenLabs voices. Labels can be renamed Male/Female after identifying each voice.</p></div>
 <div class="field"><label for="grVoiceScript">Approved narration script</label><textarea id="grVoiceScript" style="min-height:220px" placeholder="Paste the final narration script here (up to 100,000 characters)."></textarea></div>
 <button id="grMakeVoice" type="button">Generate professional MP3 voiceover</button>
 <div id="grVoiceStatus" class="status" aria-live="polite"></div>
 <a id="grVoiceDownload" style="display:none" download="global-rise-narration.mp3">Download generated narration MP3</a>
 <hr style="border-color:#26364d;margin:22px 0">
 <h2>Global Rise Media — Media Studio Handoff</h2>
 <p>यहाँ से अपने तैयार script और production package को editing desk तक ले जाएँ। ये verified workspace links हैं; dashboard से external editor की direct API automation अभी configured नहीं है।</p>
 <div class="field" style="padding:14px;border:1px solid var(--line);border-radius:10px">
  <h3>Descript — Existing video project</h3>
  <p>आपका मौजूदा 49-second video composition Descript में उपलब्ध है। वहाँ editing और final export करें।</p>
  <a href="https://web.descript.com/d0bc55c4-e6b1-4ec7-b68f-7584748de2a4/c9338" target="_blank" rel="noopener">Open Global Rise Media project in Descript</a>
 </div>
 <div class="field" style="padding:14px;border:1px solid var(--line);border-radius:10px">
  <h3>Runway — Image Studio</h3>
  <p>Connected workspace की जाँच में image generation उपलब्ध है, लेकिन video, speech और music generation अभी enabled नहीं हैं।</p>
  <a href="https://app.runwayml.com/" target="_blank" rel="noopener">Open Runway workspace</a>
 </div>
 <div class="field" style="padding:14px;border:1px solid var(--line);border-radius:10px">
  <h3>Publishing Desk — YouTube</h3>
  <p>यह अभी title, description, tags और publishing checklist तैयार करता है। Dashboard से YouTube पर automatic upload अभी configured नहीं है; owner approval और OAuth connection आवश्यक हैं।</p>
 </div>
 <p class="foot">Integration status last checked: 12 Dec 2026. किसी paid generation या storage को आपकी अनुमति के बिना शुरू नहीं किया जाएगा।</p>
</section>
<script>
(async()=>{
 const $=id=>document.getElementById(id), status=$("gemStatus"), run=$("gemRun");
 try{const h=await fetch("/api/health").then(r=>r.json());status.textContent=h.configured?"Gemini server connected · "+h.model:"Server ready; add GEMINI_API_KEY in Railway Variables to activate.";
 }catch(e){status.textContent="Gemini server status unavailable.";}
 run.addEventListener("click",async()=>{
  const prompt=$("gemPrompt").value.trim();if(!prompt){$("gemOutput").textContent="पहले task या topic लिखें।";return;}
  run.disabled=true;run.textContent="Working…";status.textContent="Gemini agent काम कर रहा है…";$("gemOutput").textContent="कृपया प्रतीक्षा करें।";
  try{const r=await fetch("/api/generate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({agent:$("gemAgent").value,prompt})});const d=await r.json();if(!r.ok)throw new Error(d.error||"Request failed");$("gemOutput").textContent=d.output||"No text returned.";status.textContent="Completed · "+d.agent+" · "+d.model;}
  catch(e){$("gemOutput").textContent=e.message;status.textContent="Gemini request could not be completed.";}
  finally{run.disabled=false;run.textContent="Run Gemini Agent";}
 });
 let fullText="";
 const voiceBtn=$("grMakeVoice"), voiceStatus=$("grVoiceStatus"), voiceDownload=$("grVoiceDownload");
 let voiceObjectUrl="";
 voiceBtn.addEventListener("click",async()=>{
  const narration=$("grVoiceScript").value.trim();
  if(!narration){voiceStatus.textContent="पहले final narration script paste करें।";return;}
  voiceBtn.disabled=true;voiceBtn.textContent="Generating voice…";voiceStatus.textContent="ElevenLabs v4 से natural narration तैयार हो रही है…";voiceDownload.style.display="none";
  try{
   const r=await fetch("/api/voiceover",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({text:narration,voiceId:$("grVoiceId").value.trim()})});
   if(!r.ok){let e={};try{e=await r.json()}catch{}throw new Error(e.error||"Voice generation failed.");}
   const blob=await r.blob();if(voiceObjectUrl)URL.revokeObjectURL(voiceObjectUrl);voiceObjectUrl=URL.createObjectURL(blob);voiceDownload.href=voiceObjectUrl;voiceDownload.style.display="inline-block";voiceStatus.textContent="Voiceover ready. MP3 file generated successfully.";
  }catch(e){voiceStatus.textContent=e.message;}
  finally{voiceBtn.disabled=false;voiceBtn.textContent="Generate professional MP3 voiceover";}
 });
 const allBtn=$("grRunAll"), allOut=$("grAllOutput"), allStatus=$("grAllStatus"), allDownload=$("grAllDownload");
 allBtn.addEventListener("click",async()=>{
  const topic=$("grAllTopic").value.trim();
  if(!topic){allOut.textContent="पहले video topic लिखें।";return;}
  allBtn.disabled=true;allBtn.textContent="Six agents working…";allStatus.textContent="AI Manager → Research → Script → Voice → Video → Publishing Desk";
  allOut.textContent="पूरा production package तैयार हो रहा है…";
  try{
   const r=await fetch("/api/full-workflow",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({topic,duration:Number($( "grAllDuration" ).value),audience:$("grAllAudience").value,languages:$("grAllLanguages").value})});
   const d=await r.json();if(!r.ok)throw new Error(d.error||"Workflow failed");
   fullText=d.output||"";allOut.textContent="";if(Array.isArray(d.agents)){d.agents.forEach((agent,index)=>{const card=document.createElement("section");card.style.cssText="padding:14px;margin:12px 0;border:1px solid var(--line);border-radius:10px;background:#0e1929";const heading=document.createElement("h3");heading.textContent=(index+1)+". "+agent.agent;const content=document.createElement("pre");content.style.cssText="white-space:pre-wrap;overflow-wrap:anywhere;font:inherit";content.textContent=agent.output;card.append(heading,content);allOut.append(card);});}else allOut.textContent=fullText;allStatus.textContent="Completed · "+d.agentCount+" separate agent steps · "+d.model;allDownload.style.display="inline-block";
  }catch(e){allOut.textContent=e.message;allStatus.textContent="Workflow could not be completed.";}
  finally{allBtn.disabled=false;allBtn.textContent="Run all 6 agents";}
 });
 allDownload.addEventListener("click",()=>{
  if(!fullText)return;
  const u=URL.createObjectURL(new Blob([fullText],{type:"text/plain;charset=utf-8"}));
  const a=document.createElement("a");a.href=u;a.download="global-rise-six-agent-production.txt";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);
 });
})();
</script>`;
      content = content.replace("</body>", widget + "\\n</body>");
    }
    send(res, 200, content, MIME[path.extname(target)] || "application/octet-stream");
  });
});
server.listen(PORT, "0.0.0.0", () => console.log("Global Rise AI server listening on " + PORT));
