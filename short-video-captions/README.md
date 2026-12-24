# Short Video Captions (draft)

Turns the transcript or description of one short video into separate copy for Instagram Reels, TikTok and YouTube Shorts.

Prepared from the n8n template [Create and publish short video clips](https://n8n.io/workflows/19709), for its creator to review. It is not listed on Druve. Only the creator of the template can decide to publish it.

- [index.mjs](index.mjs): the version that would be published
- [sample-input.txt](sample-input.txt): a fictional video transcript

## Try it on your computer

You need Node.js and an Anthropic or OpenAI API key. Your provider bills you for the usage. No Druve account is needed.

1. Put `index.mjs` and `sample-input.txt` in a new empty folder and open a terminal there.
2. Install the Druve tool:

       npm init -y
       npm install @druve/cli

3. Set your key for this terminal window, using one of these:

       export ANTHROPIC_API_KEY="your key"
       export OPENAI_API_KEY="your key"

4. Run it:

       npx druve dev test index.mjs "$(cat sample-input.txt)"

These commands are for macOS and Linux. If no key is set, the tool echoes the prompt back and the result is not a real answer.

## What to check first

The public copy of the template has empty settings, so the original prompt could not be read. The prompt here is new, written from the template's public description. If you prefer your own wording, replace the `PROMPT` text in `index.mjs`.

The length and hashtag limits are in `LIMITS`, near the top of the file. They are our choice, so please check them against the ones you use.

## What changed from the n8n workflow

- Kept: separate copy per platform, language and tone settings, and a check of length and hashtags. If a text breaks a limit, the agent asks the model once more, then lists anything still wrong.
- Left out: cutting the clip with Reap, and publishing to Instagram, YouTube and TikTok.
- The agent fetches nothing, stores nothing and posts nothing. The text goes to the AI provider the user chose.

## Listing details, if you decide to publish

Go to [druve.ai/build/new](https://druve.ai/build/new) and fill in the five steps. You do not need your own repository.

| Field | Suggested text |
|---|---|
| Name | Short Video Captions |
| Job title | Social media copywriter |
| Description | Paste the transcript of a short video, or describe it. Get separate captions for Instagram Reels and TikTok, plus a YouTube Shorts title and description. |
| Price | Your choice, or 0 for free |
| Agent code | `https://github.com/lockin2026ethan-pixel/druve-agents/blob/main/short-video-captions/index.mjs` |
| Instructions | Write different copy for each platform from the video text only. Do not invent facts. Keep to the length and hashtag limits. |
| How to use | The text in `sample-input.txt` |
| Can do | Read the text you paste. Write captions, a title, a description and hashtags. Check them against length and hashtag limits. |
| Cannot do | Watch or edit video files. Post to any platform. Promise views. |
| Data fetch targets | None |
