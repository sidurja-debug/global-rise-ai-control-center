# Global Rise AI — Control Center

An all-in-one multilingual media production workspace for Global Rise Media.

## Six-agent architecture

1. **AI Manager** — coordinates the production workflow.
2. **Global Research** — gathers and verifies topics, trends, and source material.
3. **Script Writer** — prepares scripts, titles, descriptions, and translations.
4. **Voice Studio** — prepares multilingual narration.
5. **Video Studio** — assembles footage, subtitles, music, and thumbnails.
6. **Publishing Desk** — prepares channel uploads and analytics. Publishing requires owner approval.

## Current status

This repository contains the project documentation and initial dashboard foundation. It is **not yet an autonomous AI production system**. Live research, model APIs, voice generation, video rendering, authentication, storage, and channel publishing still require secure backend services and credentials.

Never put API keys, passwords, or OAuth secrets in frontend files or commit them to Git.

## Run locally

Open `index.html` in a browser. The local topic planner does not call an AI model.

## Deployment

The static dashboard can be hosted on GitHub Pages or another static host. A secure backend is required for live AI and media workflows.
