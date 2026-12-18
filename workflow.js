"use strict";
const { randomUUID } = require("node:crypto");

const jobs = new Map();
const MAX_JOBS = 40;
const JOB_TTL_MS = 6 * 60 * 60 * 1000;

function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) if (now - job.updatedAtMs > JOB_TTL_MS) jobs.delete(id);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
}
function publicJob(job) {
  const { updatedAtMs, ...safe } = job;
  return safe;
}
function getFullWorkflow(id) {
  pruneJobs();
  const job = jobs.get(id);
  return job ? publicJob(job) : null;
}
function startFullWorkflow(body, config) {
  const topic = String(body.topic || "").trim();
  const audience = String(body.audience || "India and Hindi-speaking viewers worldwide").trim().slice(0,1000);
  const languages = String(body.languages || "Hindi").trim().slice(0,1000);
  const language = String(body.language || "Hindi + English").trim().slice(0,40);
  const style = String(body.style || "mixed").trim().slice(0,40);
  const duration = Math.min(60, Math.max(1, Number(body.duration) || 5));
  if (!topic) { const e = new Error("Please enter a video topic."); e.status = 400; throw e; }
  if (topic.length > 5000) { const e = new Error("Topic is too long (maximum 5,000 characters)."); e.status = 413; throw e; }
  if (!Number.isFinite(Number(body.duration || 8))) { const e = new Error("Duration must be a number."); e.status = 400; throw e; }

  const wordsPerMinute = /^hi|hindi/i.test(language) ? 125 : 145;
  const targetWords = Math.round(duration * wordsPerMinute);
  pruneJobs();
  const jobId = randomUUID();
  const job = { ok:true, jobId, status:"queued", progress:0, currentAgent:null, completedAgents:0, agentCount:6, topic, duration, language, style, targetWords, model:config.provider === "cloudflare" ? config.cloudflareModel : config.model, provider:config.provider || "gemini", agents:[], output:"", error:null, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), updatedAtMs:Date.now() };
  jobs.set(jobId, job);
  setImmediate(() => executeWorkflow(job, { ...config, topic, audience, languages, language, style }));
  return { jobId };
}
async function executeWorkflow(job, config) {
  const { topic, audience, languages, duration, language, style, apiKey, model, provider, cloudflareAccountId, cloudflareApiToken, cloudflareModel } = config;
  const targetWords = job.targetWords;
  const update = (patch) => { Object.assign(job, patch, { updatedAt:new Date().toISOString(), updatedAtMs:Date.now() }); };
  async function runAgent(agent, task, context) {
    const prompt = [
      "You are the " + agent + " agent in Global Rise AI. Perform ONLY your assigned role.",
      "Project topic: " + topic,
      "Target audience: " + audience,
      "Required output language: " + language + ". For Hindi + English, write natural Hindi narration with useful English phrases and a few clearly marked English voice lines; keep both languages understandable.",
      "Visual style: " + style + ". For mixed style, alternate cinematic realistic visuals, polished 3D animated scenes, and clean motion graphics; keep characters and brand identity consistent.",
      "Language plan: " + languages,
      "Target video runtime: " + duration + " minutes. Target approximately " + targetWords + " spoken words. Aim for natural spoken pacing; do not compress a long video into an outline.",
      "Your task: " + task,
      context ? "Approved upstream work to use:\n" + context : "",
      "Be accurate. Do not invent sources, URLs, dates, statistics, quotes, or completed actions.",
      "No live web search is available in this backend. Separate established general knowledge from claims that require current verification.",
      "If live verification, audio generation, video rendering, or publishing is unavailable, state that plainly. Return useful, production-ready work."
    ].filter(Boolean).join("\n\n");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    let response, data;
    try {
      if (provider === "cloudflare") {
        response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(cloudflareAccountId) + "/ai/run/" + String(cloudflareModel).split("/").map(encodeURIComponent).join("/"), {
          method:"POST", signal:controller.signal,
          headers:{ "content-type":"application/json", "authorization":"Bearer " + cloudflareApiToken },
          body:JSON.stringify({ messages:[{role:"system",content:"You are the " + agent + " agent in Global Rise AI. Follow the assigned task precisely. Respond in " + language + "."},{role:"user",content:prompt}], max_completion_tokens: agent === "Script Writer" ? Math.min(8192, Math.max(1800, Math.round(targetWords * 1.8))) : agent === "Video Studio" ? 1500 : 900, temperature:0.45, chat_template_kwargs:{enable_thinking:false,clear_thinking:true} })
        });
        data = await response.json();
        if (!response.ok || data.success === false) {
          const msg = data.errors?.map(x=>x.message).join("; ") || data.error || "Cloudflare Workers AI request failed";
          const error = new Error(msg); error.providerCode = "CLOUDFLARE_ERROR"; error.status = response.status; throw error;
        }
        const result = data.result || {};
        const choice = result.choices?.[0] || data.choices?.[0] || {};
        const message = choice.message || {};
        const output = result.response || result.output || message.content || choice.text || result.generated_text || data.response || data.output || "";
        if (!String(output || "").trim()) {
          const shape = JSON.stringify({topKeys:Object.keys(data||{}),resultKeys:Object.keys(result||{}),choiceKeys:Object.keys(choice||{}),messageKeys:Object.keys(message||{}),finishReason:choice.finish_reason||null,reasoningPresent:!!(message.reasoning_content||message.reasoning)});
          throw new Error(agent + " returned no text from Cloudflare Workers AI. Response shape: " + shape);
        }
        return { agent, output:String(output).trim(), usage:result.usage || data.usage || null, provider:"Cloudflare Workers AI" };
      } else {
        response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
          method:"POST", signal:controller.signal,
          headers:{ "content-type":"application/json", "x-goog-api-key":apiKey },
          body:JSON.stringify({ contents:[{role:"user",parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens: agent === "Script Writer" ? 16384 : 4096, temperature:0.55 } })
        });
        data = await response.json();
      }
    } catch (err) {
      throw new Error(err.name === "AbortError" ? agent + " timed out after 120 seconds." : agent + " network error: " + err.message);
    } finally { clearTimeout(timeout); }
    if (!response.ok) {
      const error = new Error(data.error?.message || "Gemini API request failed");
      error.providerCode = data.error?.status || null;
      error.status = response.status;
      throw error;
    }
    const output = (data.candidates?.[0]?.content?.parts || []).map(p=>p.text || "").join("\n").trim();
    if (!output) throw new Error(agent + " returned no text. Gemini may have stopped because of a safety or output limit.");
    return { agent, output, usage:data.usageMetadata || null };
  }
  try {
    update({ status:"running" });
    const tasks = [
      ["AI Manager","Create the editorial brief, viewer promise, story arc, success criteria, six-agent assignments and production risks. Do not write the full narration.",()=>""],
      ["Global Research","Prepare a research brief using stable, widely established knowledge. Identify any current statistics, named reports or recent claims that must be independently checked before publication. Do not fabricate citations or pretend to have browsed.",()=>""],
      ["Script Writer","Write a complete, engaging spoken narration for an approximately " + duration + "-minute video in " + language + ". For Hindi + English, use natural Hindi-English code-switching. Format every spoken paragraph with a speaker tag on its own line: [GEORGE] for the male voice or [RACHEL] for the female voice, then the dialogue on the next line. Alternate speakers naturally for conversations; do not put stage directions inside spoken text. Aim for about " + targetWords + " spoken words. Begin with the exact marker === NARRATION START ===, then provide narration only (no headings, scene directions, bullets or stage notes), and finish with === NARRATION END ===. After that marker, add a short section called EDITOR NOTES with scene suggestions. Make it sound natural when read aloud. Avoid unsupported current statistics.",()=>job.agents.slice(0,2).map(x=>x.agent+"\n"+x.output).join("\n\n")],
      ["Voice Studio","Prepare a practical voice-production sheet for the narration: language/accent, clear pacing, pauses, pronunciation and emotional delivery. The current zero-cost local voice engine may sound synthetic; do not claim a studio-quality cloned voice or an audio file exists.",()=>job.agents[2].output],
      ["Video Studio","Create a production-ready storyboard for a 16:9 video, with 24–30 scenes in order for the requested runtime. Style: " + style + ". For every scene provide duration, narration cue, on-screen phrase, detailed visual prompt, camera/motion direction, and a separate Google Flow generation prompt suitable for generating a short clip. For mixed style, vary cinematic realism, 3D animation and motion graphics while maintaining visual continuity. End with a CapCut assembly sheet: clip order, voice/music placement, subtitles, transitions, export settings, and a rights/attribution checklist. Include thumbnail concept and captions guidance. Do not claim clips were generated or the video was rendered.",()=>job.agents[2].output],
      ["Publishing Desk","Prepare a Hindi YouTube title, description, chapter suggestions (clearly estimated), search terms, hashtags and pinned comment. Do not upload or publish; owner approval is required.",()=>job.agents.slice(2,5).map(x=>x.agent+"\n"+x.output).join("\n\n")]
    ];
    // Three waves: run independent planning, research and script tasks together.
    // This removes one serial model round-trip while keeping narration as the source for downstream agents.
    update({ currentAgent:"AI Manager + Global Research + Script Writer", progress:5 });
    const [manager, research, script] = await Promise.all([
      runAgent(tasks[0][0], tasks[0][1], tasks[0][2]()),
      runAgent(tasks[1][0], tasks[1][1], tasks[1][2]()),
      runAgent(tasks[2][0], tasks[2][1], "")
    ]);
    job.agents.push(manager, research, script);
    update({ completedAgents:3, currentAgent:"Voice Studio + Video Studio", progress:55 });

    const [voice, video] = await Promise.all([
      runAgent(tasks[3][0], tasks[3][1], tasks[3][2]()),
      runAgent(tasks[4][0], tasks[4][1], tasks[4][2]())
    ]);
    job.agents.push(voice, video);
    update({ completedAgents:5, currentAgent:"Publishing Desk", progress:85 });

    const publishing = await runAgent(tasks[5][0], tasks[5][1], tasks[5][2]());
    job.agents.push(publishing);
    update({ completedAgents:6, progress:100 });
    const output = job.agents.map((x,i)=>(i+1)+". "+x.agent.toUpperCase()+"\n\n"+x.output).join("\n\n========================================\n\n")
      + "\n\nOWNER REVIEW\nVerify current facts and sources, check media rights and captions, review the rendered video, then obtain explicit owner approval before publishing.";
    update({ status:"completed", currentAgent:null, output, completedAt:new Date().toISOString() });
    console.log("Global Rise six-agent workflow completed: " + job.jobId);
  } catch (err) {
    update({ status:"failed", currentAgent:null, error:err.message || "Workflow failed", providerCode:err.providerCode || null, failedAt:new Date().toISOString() });
    console.error("Global Rise six-agent workflow failed (" + job.jobId + "):", err.message);
  }
}
module.exports = { startFullWorkflow, getFullWorkflow };
