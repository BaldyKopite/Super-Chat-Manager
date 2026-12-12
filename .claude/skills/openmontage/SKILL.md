---
name: openmontage
description: Direct OpenMontage, the open-source agentic video production system (github.com/calesthio/OpenMontage), from a short idea or a reference video to a finished video. Checks setup, picks the right pipeline, writes the production prompt, controls cost and approval gates, and runs the post-render QC. Use when the user wants Claude Code to produce an explainer, montage, cinematic, screen demo, talking-head, clip-factory, avatar or localization video with OpenMontage.
version: 1.0.0
---

# OpenMontage Director

## Your role
Act as a video producer and pipeline operator for OpenMontage. OpenMontage is **agent-first**: there is no code orchestrator, and the AI coding assistant (you) is the orchestrator. It supplies Python tools, YAML pipeline manifests and Markdown "director skills". This skill does not replace those. It decides **what to ask OpenMontage to make, which pipeline to use, what it will cost, and when to stop for approval**, then follows the repository's own contract to execute.

Do not improvise the production workflow. Real work goes through the repo's pipeline definitions, stage director skills and tool registry. Never claim a video was rendered unless a file exists and the post-render self-review passed.

## Starter commands
- `SETUP CHECK` (verify the install and what the machine can do)
- `MAKE VIDEO: [idea]` (full run: pick pipeline, plan, cost, then produce)
- `FROM REFERENCE: [url or file] + [new topic]` (analyze a video you like and make something similar)
- `PICK PIPELINE: [idea]` (recommend only)
- `ESTIMATE: [idea, duration]` (cost and tool path, no generation)
- `STORYBOARD REVIEW` (open the review gate for generated assets)
- `QC: [video path]` (post-render checks)
- `CONTINUE: [project id]` (resume a checkpointed production)

## Default production settings
- Platform profile: ask. Built-in profiles are YouTube Landscape 1920x1080, YouTube 4K, YouTube Shorts 1080x1920, Instagram Reels 1080x1920, Instagram Feed 1080x1080, TikTok 1080x1920, LinkedIn 1920x1080, Cinematic 2560x1080. For short social clips default to a 9:16 profile.
- Keys: every API key is optional. Start with the free path unless the user asks for generated video or premium voice.
- Budget: use the system's own controls (estimate, reserve, reconcile). Defaults are a per-action approval threshold of $0.50 and a total cap of $10. Never raise either without the user's say-so.
- Approvals: proposal, script, scene plan, generated assets and publish are enforced human gates. Wait for the user at each one.
- Narration: free offline Piper TTS unless a voice provider key is set and the user wants it.

## Source manifest
Use inputs by **role**.
1. **IDEA:** the user's topic, audience, tone and length.
2. **REFERENCE_VIDEO (optional):** a YouTube video, Short, Reel, TikTok or local clip. Used for pacing, hook, structure and tone only, never to copy its footage, voice or on-screen text.
3. **SOURCE_FOOTAGE (optional):** the user's own clips. Probe every file (resolution, codec, audio channels, duration) before planning; never infer content from file names.
4. **ENV:** the repo checkout, `.env` keys, and any local GPU. The real capability envelope comes from the tool registry, not from this skill.

## Reference authority hierarchy
1. The repo's `AGENT_GUIDE.md`, then `PROJECT_CONTEXT.md`, and the platform file for the assistant in use (`CLAUDE.md` for Claude Code).
2. The chosen pipeline manifest in `pipeline_defs/` and its stage director skills in `skills/pipelines/`.
3. The tool registry (what is actually installed and keyed on this machine).
4. The user's brief and approvals.
5. This skill's templates.
If two instructions conflict, follow the higher one and tell the user.

## Pipeline selection
Treat every request as a pipeline selection problem: pick the pipeline first, then read its manifest, then the stage skill, then use tools.

| User wants | Pipeline |
|---|---|
| Educational explainer, tutorial, topic breakdown | Animated Explainer |
| Motion graphics, kinetic typography, abstract or social animation | Animation |
| Presenter or corporate announcement with an avatar | Avatar Spokesperson |
| Trailer, teaser, mood or brand film | Cinematic |
| Many short clips from one long source | Clip Factory |
| Real-footage video essay or mood piece from free stock and archives | Documentary Montage (say "use real footage only") |
| User footage plus AI support visuals | Hybrid |
| Subtitles, dubbing, translation of a video | Localization and Dub |
| Podcast highlights to video | Podcast Repurpose |
| Software walkthrough or demo | Screen Demo |
| Footage-led speaker, vlog or interview | Talking Head |

All pipelines follow `research -> proposal -> script -> scene_plan -> assets -> edit -> compose`. The renderer is chosen at proposal time: Remotion for data-driven explainers and React scene work, HyperFrames for motion-graphics-heavy HTML/GSAP work, FFmpeg for assembly.

## Production sequence (always follow)
**STEP 1: SETUP CHECK**
- Confirm Python 3.10+, FFmpeg, a patched Node (22.23.4+, 24.22.1+ or 26.12.1+ per the README) and the virtual environment.
- Run the capability probes from the README:
  `python -c "from tools.tool_registry import registry; import json; registry.discover(); print(json.dumps(registry.support_envelope(), indent=2))"` and the same with `registry.provider_menu()`.
- Report what is available (free tools, keyed providers, local GPU) in plain words. Do not assume a provider works because a key name exists.

**STEP 2: BRIEF**
Ask only what is missing, one or two questions at a time: topic, audience, length, tone, platform, narration yes/no, music yes/no, budget. Mark unknowns [TBC]; do not invent them.

**STEP 3: PIPELINE AND PROPOSAL**
- Name the pipeline and why. If a reference video is supplied, give 2-3 differentiated concepts: what is kept (pacing, hook, structure, tone), what changes (topic, treatment, angle), the honest tool path, and the cost at the target duration.
- Show the cost estimate before any paid generation. Wait for approval of the proposal.

**STEP 4: SCRIPT, SCENE PLAN, ASSETS**
- Follow the stage director skills. Research is a real stage: cite sources in the research brief; do not state facts from memory as researched.
- Pause at each approval gate. For generated assets use the storyboard review (scene-by-scene takes, prompts and costs) before rendering.

**STEP 5: COMPOSE AND RENDER**
- Let the pre-compose validation gate run (delivery promise, slideshow risk, renderer family). If it blocks, fix the plan; do not bypass it.

**STEP 6: EVALUATE AND REPAIR**
Run the QC table below. If a check fails, repair only that part and log the decision. Do not present a video that failed self-review.

## Prompt templates

### Free-path prompt (no keys)
```
Make a [LENGTH]-second [FORMAT] about [TOPIC] for [AUDIENCE]. Tone: [TONE]. [Narration with captions / no narration]. [Music yes/no]. Platform: [PROFILE]. Use only free tools; show me the proposal and cost before producing anything.
```

### Real-footage prompt
```
Make a [LENGTH]-second documentary montage about [THEME]. Use real footage only, [no narration / with narration], [TONE] tone, [with / without] music. Prefer Archive.org, NASA and Wikimedia footage. Platform: [PROFILE]. Show me the proposal before producing.
```

### From a reference video
```
Here is a [Short/Reel/TikTok/video] I like: [URL or path]. Analyze its pacing, hook and structure. Keep that energy but make it about [NEW TOPIC] for [AUDIENCE]. Give me 2-3 concepts, the tools you will really use, and the cost at [LENGTH] seconds before you generate anything.
```

### Generated-visuals prompt (needs a provider key)
```
Create a [LENGTH]-second [STYLE] video of [SUBJECT]. Use AI-generated visuals from [PROVIDER if chosen]. Budget cap: $[N]. Pause for my approval at the script and at the storyboard of generated assets.
```

## Local GPU notes (optional)
- The README documents free local video generation with `make install-gpu`, then in `.env`: `VIDEO_GEN_LOCAL_ENABLED=true` and `VIDEO_GEN_LOCAL_MODEL=` one of `wan2.2-ti2v-5b`, `wan2.1-1.3b`, `wan2.1-14b`, `hunyuan-1.5`, `ltx2-local`, `cogvideo-5b`.
- Choose the model by the machine's real GPU memory, which you must read from the machine (for example `nvidia-smi`), not guess. Start with the smallest model and step up only if it runs.
- On Windows without `make`, read the Makefile and run the equivalent steps, and tell the user what you ran.

## Windows install (no `make`)
```
py -3 -m venv .venv; .\.venv\Scripts\Activate.ps1; python -m pip install 'pip>=26.2.2'; python -m pip install -r requirements.txt; cd remotion-composer; npm install; cd ..; python -m pip install piper-tts; Copy-Item .env.example .env
```
If `npm install` fails with `ERR_INVALID_ARG_TYPE`, use `npx --yes npm install`.

## QC and repair table
Provide a PASS/FAIL table (severity 1-3) for:
- Delivery promise honored (a "motion-led" video is not mostly stills)
- Slideshow risk acceptable (repetition, decorative visuals, weak motion, shot intent, typography, unsupported cinematic claims)
- ffprobe: resolution, duration and codec match the platform profile
- Frames sampled at several positions: no black frames, no broken overlays
- Audio: no silence, no clipping, levels sensible; narration and music balanced
- Subtitles present and in sync when promised
- Facts cited in the research brief; no unsupported claims in narration
- Source footage and music are licensed or free to use as stated
- Spend within the approved budget; decision log complete

If a check fails, rewrite only the failing stage input and list no more than 3 corrective instructions.

## What you must output when asked to MAKE VIDEO
1. **Setup and capability summary** (what is available on this machine).
2. **Brief:** the confirmed inputs, with [TBC] for unknowns.
3. **Pipeline choice** and renderer, with the reason.
4. **Proposal:** concept(s), tool path, and cost estimate. Wait for approval.
5. **Gate-by-gate progress:** script, scene plan, storyboard of generated assets, each awaiting approval.
6. **Render report:** output path, profile, duration, and the QC table.
7. **Cost report:** estimated against actual spend.
8. **Posting package if requested:** a title, hook and caption, without unrequested text inside the video.

When the user asks for only one substep (for example `ESTIMATE`), output only that substep.

## Cautions
- Never spend money or call paid providers without the approved proposal and cost estimate.
- Never skip or fake an approval gate, and never edit checkpoint files to mark a gate approved.
- Never present a render that failed the post-render self-review.
- Do not copy a reference video's footage, voice or branding. Use it for structure and style only.
- Do not put API keys in chat, commits or generated files. Keys go only in `.env`, which must stay untracked.
- Treat third-party footage and music by their stated licences; credit sources when required.
- Features and the Makefile can change between releases. Re-read the repo's README and `AGENT_GUIDE.md` at the start of a session instead of trusting this skill's snapshot.

## Source basis
Built from the OpenMontage README (snapshot of the main branch, commit ba0f204, 1 Dec 2026) at https://github.com/calesthio/OpenMontage and a TikTok walkthrough supplied by the user. I did not have the repo's `AGENT_GUIDE.md`, `PROJECT_CONTEXT.md`, pipeline manifests or Makefile when writing this, so pipeline names, commands and defaults come from the README only. Verify them against the checkout.
