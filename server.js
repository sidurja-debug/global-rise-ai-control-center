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
    req.on("data", chunk => { data += chunk; if (data.length > 600000) reject(new Error("Request too large (maximum 600 KB).")); });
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
  if (req.method === "POST" && url.pathname === "/api/voiceover") {
    if (!process.env.ELEVENLABS_API_KEY) return send(res, 503, { error:"Voice Studio is not connected yet. Add ELEVENLABS_API_KEY as a Railway secret. Do not paste the key into this page." });
    try {
      const body = await readBody(req);
      const text = String(body.text || "").trim();
      const voiceId = String(body.voiceId || process.env.ELEVENLABS_VOICE_ID || "").trim();
      if (!text) return send(res, 400, { error:"Paste the approved narration script first." });
      if (!voiceId) return send(res, 400, { error:"Add an ElevenLabs voice ID in the Voice Studio field or Railway variable ELEVENLABS_VOICE_ID." });
      if (text.length > 100000) return send(res, 413, { error:"Script exceeds the 100,000-character Eleven v4 limit. Split it into sections." });
      const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(voiceId) + "?output_format=mp3_44100_128", {
        method:"POST",
        headers:{ "content-type":"application/json", "xi-api-key":process.env.ELEVENLABS_API_KEY, "accept":"audio/mpeg" },
        body:JSON.stringify({ text, model_id:"eleven_v4", voice_settings:{ stability:0.55, similarity_boost:0.8, style:0.35, use_speaker_boost:true } })
      });
      if (!response.ok) return send(res, response.status, { error:"ElevenLabs voice generation failed: " + (await response.text()).slice(0,1200) });
      const audio = Buffer.from(await response.arrayBuffer());
      res.writeHead(200, { "content-type":"audio/mpeg", "content-length":audio.length, "content-disposition":"attachment; filename=global-rise-narration.mp3", "cache-control":"no-store", "x-content-type-options":"nosniff" });
      return res.end(audio);
    } catch (err) { return send(res, 500, { error:err.message || "Voice generation failed." }); }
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
      const duration = Math.min(60, Math.max(15, Number(body.duration) || 15));
      const targetWords = Math.round(duration * 145);
      if (!topic) return send(res, 400, { error:"Please enter a video topic." });
      if (topic.length > 5000) return send(res, 413, { error:"Topic is too long." });

      async function runAgent(agent, task, context) {
        const prompt = [
          "You are the " + agent + " agent in Global Rise AI. Perform ONLY your assigned role.",
          "Project topic: " + topic,
          "Target audience: " + audience,
          "Language plan: " + languages,
          "Target video runtime: " + duration + " minutes. Target approximately " + targetWords + " spoken words. For long videos, write a complete, detailed narration and do not compress into an outline.",
          "Your task: " + task,
          context ? "Approved upstream work to use:\\n" + context : "",
          "Be accurate. Do not invent sources, URLs, dates, statistics, quotes, or completed actions.",
          "If live verification, audio generation, video rendering, or publishing is unavailable, state that plainly. Return useful, production-ready work."
        ].filter(Boolean).join("\\n\\n");
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(MODEL) + ":generateContent", {
          method:"POST",
          headers:{ "content-type":"application/json", "x-goog-api-key":process.env.GEMINI_API_KEY },
          body:JSON.stringify({ contents:[{role:"user",parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens: agent === "Script Writer" ? 16384 : 4096, temperature:0.6 } })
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
