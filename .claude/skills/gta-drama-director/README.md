# GTA Drama Director Skill

A reusable prompt-engineering skill built around the four actual project reference sheets provided in this conversation.

## Package
- `SKILL.md`: full operating instructions for an AI showrunner / prompt director.
- `EXAMPLE_EPISODE.md`: a worked 60s pilot, with eight Seedream 5.5 first-frame prompts and eight Seedance 2.5 motion prompts.
- `assets/CHARACTER_01_MALE.png`: male protagonist reference sheet.
- `assets/CHARACTER_02_FEMALE.png`: female protagonist reference sheet.
- `assets/WORLD_LIGHTING_REFERENCE.png`: six-view world and lighting sheet.
- `assets/MOVEMENT_CAMERA_REFERENCE.png`: annotated movement and camera sheet.

## Quick start
Attach or include `SKILL.md` as instructions in your AI project / custom skill. Provide the four assets as references. Ask:

> CREATE EPISODE: A pizza delivery driver is hunted by police. A mysterious blonde woman hides him in her apartment. He discovers the bag contains evidence that could ruin a police chief. Vertical 9:16, 60 seconds, 8 clips, grounded GTA VI-inspired open-world gameplay style, realistic dialogue and an earned cliffhanger.

Use Seedream 5.5 for the first frames; use Seedance 2.5 in reference-to-video mode for each short clip. Map image and video references according to the upload order in your chosen app. The scene stills should be separate 9:16 compositions rather than the entire three-panel character sheet or six-panel world sheet.

The original gameplay video was part of earlier conversation context, but is not bundled into this portable ZIP to avoid adding an 82MB source video. If you still have it, use it as an optional camera motion reference and explicitly tell Seedance not to copy its characters or action.
