const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const MIME = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".png":"image/png", ".jpg":"image/jpeg", ".svg":"image/svg+xml", ".ico":"image/x-icon" };

function send(res, status, body, type="application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control":"no-store", "x-content-type-options":"nosniff" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => { data += chunk; if (data.length > 100000) reject(new Error("Request too large")); });
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { reject(new Error("Invalid JSON")); } });
    req.on("error", reject);
  });
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/health") {
    return send(res, 200, { ok:true, provider:"Google Gemini API", model:MODEL, configured:!!process.env.GEMINI_API_KEY });
  }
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
  if (req.method === "POST" && url.pathname === "/api/full-workflow") {
    if (!process.env.GEMINI_API_KEY) return send(res, 503, { error:"Gemini API key is not configured." });
    try {
      const body = await readBody(req);
      const topic = String(body.topic || "").trim();
      const audience = String(body.audience || "USA, UK, Canada, Australia, Europe, Middle East, India, Africa, Latin America").slice(0,1000);
      const languages = String(body.languages || "English master, Hindi guidance, Spanish, Arabic, French, Portuguese").slice(0,1000);
      const duration = Math.min(8, Math.max(2, Number(body.duration) || 4));
      const targetWords = Math.round(duration * 145);
      if (!topic) return send(res, 400, { error:"Please enter a video topic." });
      if (topic.length > 5000) return send(res, 413, { error:"Topic is too long." });

      async function runAgent(agent, task, context) {
        const prompt = [
          "You are the " + agent + " agent in Global Rise AI. Perform ONLY your assigned role.",
          "Project topic: " + topic,
          "Target audience: " + audience,
          "Language plan: " + languages,
          "Target video runtime: " + duration + " minutes.",
          "Your task: " + task,
          context ? "Approved upstream work to use:\\n" + context : "",
          "Be accurate. Do not invent sources, URLs, dates, statistics, quotes, or completed actions.",
          "If live verification, audio generation, video rendering, or publishing is unavailable, state that plainly. Return useful, production-ready work."
        ].filter(Boolean).join("\\n\\n");
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(MODEL) + ":generateContent", {
          method:"POST",
          headers:{ "content-type":"application/json", "x-goog-api-key":process.env.GEMINI_API_KEY },
          body:JSON.stringify({ contents:[{role:"user",parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens: agent === "Script Writer" ? 8192 : 3072, temperature:0.6 } })
        });
        const data = await response.json();
        if (!response.ok) {
          const error = new Error(data.error?.message || "Gemini API request failed");
          error.status = response.status;
          error.providerCode = data.error?.status || null;
          throw error;
        }
        const output = (data.candidates?.[0]?.content?.parts || []).map(p=>p.text || "").join("\\n").trim();
        if (!output) throw new Error(agent + " returned no text.");
        return { agent, output, usage:data.usageMetadata || null };
      }

      const agents = [];
      agents.push(await runAgent("AI Manager", "Create the editorial brief, audience angle, success criteria, sequence of work, and risks. Do not write the full script yet.", ""));
      agents.push(await runAgent("Global Research", "Create a research brief. Separate stable background knowledge from claims that need current primary-source verification. Live web research is not available in this backend; do not fabricate citations.", agents[0].output));
      agents.push(await runAgent("Script Writer", "Write the complete English narration for about " + duration + " minutes: approximately " + targetWords + " spoken words, excluding headings and scene notes. Include a strong hook, clear transitions, and scene cues. Do not replace it with an outline.", agents.slice(0,2).map(x=>x.agent+"\\n"+x.output).join("\\n\\n")));
      agents.push(await runAgent("Voice Studio", "Prepare a voice-production sheet for the approved script: delivery, pacing, pronunciation, pauses, emotion, and translation guidance. Do not claim an audio file was generated.", agents[2].output));
      agents.push(await runAgent("Video Studio", "Create a scene-by-scene production plan matched to the script, with visuals, B-roll ideas, on-screen text, caption notes, thumbnail concept, music-rights cautions, and edit timing. Do not claim a rendered video exists.", agents[2].output));
      agents.push(await runAgent("Publishing Desk", "Prepare YouTube title options, description, estimated chapters, tags, hashtags, pinned comment, Shorts cutdown, and localization checklist. Do not upload or publish; owner approval is required.", agents.slice(2,5).map(x=>x.agent+"\\n"+x.output).join("\\n\\n")));

      const output = agents.map((x,i)=>(i+1)+". "+x.agent.toUpperCase()+"\\n\\n"+x.output).join("\\n\\n========================================\\n\\n")
        + "\\n\\nOWNER REVIEW\\nVerify current facts and sources, check translation quality and media rights, render and review the final video, then obtain explicit owner approval before publishing.";
      console.log("Six independent agent steps completed for " + MODEL + " on topic: " + topic.slice(0,120));
      return send(res, 200, { ok:true, model:MODEL, topic, duration, targetWords, agentCount:agents.length, agents, output });
    } catch (err) {
      console.error("Six-agent workflow failed:", err.message);
      return send(res, err.status || 500, { error:err.message || "Workflow failed", providerCode:err.providerCode || null });
    }
  }
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error:"Method not allowed" });
  let pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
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
 <div class="field"><label for="grAllAudience">Target audience</label><input id="grAllAudience" value="USA, UK, Canada, Australia, Europe, Middle East, India, Africa, Latin America"></div>\n <div class="field"><label for="grAllLanguages">Language plan</label><input id="grAllLanguages" value="English master, Hindi guidance, Spanish, Arabic, French, Portuguese"></div>\n <div class="field"><label for="grAllDuration">Video duration</label><select id="grAllDuration"><option value="4" selected>4 minutes</option><option value="5">5 minutes</option><option value="6">6 minutes</option><option value="7">7 minutes</option><option value="8">8 minutes</option></select></div>
 <button id="grRunAll" type="button">Run all 6 agents</button>
 <div class="field"><label>Complete six-agent output</label><div id="grAllOutput" class="result" aria-live="polite">Your complete production package will appear here.</div></div>
 <button id="grAllDownload" type="button" style="display:none">Download production package</button>
 <div id="grAllStatus" class="status" aria-live="polite"></div> <p class="foot">Free Tier quotas and model availability are controlled by Google. Do not enter passwords or private personal data. Publishing is not connected.</p>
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
