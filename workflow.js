"use strict";
const { randomUUID } = require("node:crypto");

const jobs = new Map();
const MAX_JOBS = 40;
const JOB_TTL_MS = 6 * 60 * 60 * 1000;
const STAGES = ["AI Manager","Global Research","Script Writer","Voice Studio","Video Studio","Publishing Desk"];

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
  const audience = String(body.audience || "USA, UK, Canada, Australia, Europe, Middle East, India, Africa, Latin America").trim().slice(0,1000);
  const languages = String(body.languages || "English master, Hindi guidance, Spanish, Arabic, French, Portuguese").trim().slice(0,1000);
  const duration = Math.min(60, Math.max(1, Number(body.duration) || 15));
  if (!topic) { const e = new Error("Please enter a video topic."); e.status = 400; throw e; }
  if (topic.length > 5000) { const e = new Error("Topic is too long (maximum 5,000 characters)."); e.status = 413; throw e; }
  if (!Number.isFinite(Number(body.duration || 15))) { const e = new Error("Duration must be a number."); e.status = 400; throw e; }

  pruneJobs();
  const jobId = randomUUID();
  const job = { ok:true, jobId, status:"queued", progress:0, currentAgent:null, completedAgents:0, agentCount:6, topic, duration, targetWords:Math.round(duration*145), model:config.model, agents:[], output:"", error:null, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), updatedAtMs:Date.now() };
  jobs.set(jobId, job);
  setImmediate(() => executeWorkflow(job, { ...config, topic, audience, languages }));
  return { jobId };
}
async function executeWorkflow(job, config) {
  const { topic, audience, languages, duration, apiKey, model } = config;
  const targetWords = job.targetWords;
  const update = (patch) => { Object.assign(job, patch, { updatedAt:new Date().toISOString(), updatedAtMs:Date.now() }); };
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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    let response, data;
    try {
      response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method:"POST", signal:controller.signal,
        headers:{ "content-type":"application/json", "x-goog-api-key":apiKey },
        body:JSON.stringify({ contents:[{role:"user",parts:[{text:prompt}]}], generationConfig:{ maxOutputTokens: agent === "Script Writer" ? 16384 : 4096, temperature:0.6 } })
      });
      data = await response.json();
    } catch (err) {
      throw new Error(err.name === "AbortError" ? agent + " timed out after 120 seconds." : agent + " network error: " + err.message);
    } finally { clearTimeout(timeout); }
    if (!response.ok) {
      const error = new Error(data.error?.message || "Gemini API request failed");
      error.providerCode = data.error?.status || null;
      error.status = response.status;
      throw error;
    }
    const output = (data.candidates?.[0]?.content?.parts || []).map(p=>p.text || "").join("\\n").trim();
    if (!output) throw new Error(agent + " returned no text. Gemini may have stopped because of a safety or output limit.");
    return { agent, output, usage:data.usageMetadata || null };
  }
  try {
    update({ status:"running" });
    const tasks = [
      ["AI Manager","Create the editorial brief, audience angle, success criteria, sequence of work, and risks. Do not write the full script yet.",()=>""],
      ["Global Research","Create a research brief. Separate stable background knowledge from claims that need current primary-source verification. Live web research is not available in this backend; do not fabricate citations.",()=>job.agents[0].output],
      ["Script Writer","Write the complete English narration for about " + duration + " minutes: approximately " + targetWords + " spoken words, excluding headings and scene notes. Include a strong hook, clear transitions, and scene cues. Do not replace it with an outline.",()=>job.agents.slice(0,2).map(x=>x.agent+"\\n"+x.output).join("\\n\\n")],
      ["Voice Studio","Prepare a voice-production sheet for the approved script: delivery, pacing, pronunciation, pauses, emotion, and translation guidance. Do not claim an audio file was generated.",()=>job.agents[2].output],
      ["Video Studio","Create a scene-by-scene production plan matched to the script, with visuals, B-roll ideas, on-screen text, caption notes, thumbnail concept, music-rights cautions, and edit timing. Do not claim a rendered video exists.",()=>job.agents[2].output],
      ["Publishing Desk","Prepare YouTube title options, description, estimated chapters, tags, hashtags, pinned comment, Shorts cutdown, and localization checklist. Do not upload or publish; owner approval is required.",()=>job.agents.slice(2,5).map(x=>x.agent+"\\n"+x.output).join("\\n\\n")]
    ];
    for (let i=0;i<tasks.length;i++) {
      const [agent, task, context] = tasks[i];
      update({ currentAgent:agent, progress:Math.round((i/tasks.length)*100) });
      const result = await runAgent(agent, task, context());
      job.agents.push(result);
      update({ completedAgents:job.agents.length, progress:Math.round(((i+1)/tasks.length)*100) });
    }
    const output = job.agents.map((x,i)=>(i+1)+". "+x.agent.toUpperCase()+"\\n\\n"+x.output).join("\\n\\n========================================\\n\\n")
      + "\\n\\nOWNER REVIEW\\nVerify current facts and sources, check translation quality and media rights, render and review the final video, then obtain explicit owner approval before publishing.";
    update({ status:"completed", currentAgent:null, output, completedAt:new Date().toISOString() });
    console.log("Global Rise six-agent workflow completed: " + job.jobId);
  } catch (err) {
    update({ status:"failed", currentAgent:null, error:err.message || "Workflow failed", providerCode:err.providerCode || null, failedAt:new Date().toISOString() });
    console.error("Global Rise six-agent workflow failed (" + job.jobId + "):", err.message);
  }
}
module.exports = { startFullWorkflow, getFullWorkflow };
