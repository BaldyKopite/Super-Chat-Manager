# OpenMontage Skill

A director skill for [OpenMontage](https://github.com/calesthio/OpenMontage), the open-source agentic video production system. It does not replace the repo's own instructions. It checks setup, picks the pipeline, writes the production prompt, controls cost and approval gates, and runs the post-render QC.

## Package
- `SKILL.md`: operating instructions, pipeline table, prompt templates, QC table.

## Quick start
1. Install OpenMontage (see the Windows commands in `SKILL.md`, or `make setup` on macOS/Linux) and open that folder in Claude Code.
2. Make this skill available there (copy the `openmontage` folder into that project's `.claude/skills/` or your `~/.claude/skills/`).
3. Ask:

> SETUP CHECK

then

> MAKE VIDEO: a 45-second animated explainer about why the sky is blue, TikTok profile, free tools only

The skill shows a proposal and cost estimate first and waits for your approval at each gate.

## Notes
- Written from the README only. Check pipeline names and commands against your checkout.
- Every API key is optional. The free path uses Piper TTS, Remotion, HyperFrames and FFmpeg.
