# LinkedIn Post Planner (draft)

Tell it about your brand and your readers. It suggests three topics, writes a LinkedIn post for the first one, and adds hashtags and an image idea.

Prepared from the n8n template [Create scheduled LinkedIn thought leadership posts](https://n8n.io/workflows/17372), for its creator to review. It is not listed on Druve. Only the creator of the template can decide to publish it.

- [index.mjs](index.mjs): the version that would be published
- [sample-input.txt](sample-input.txt): a fictional example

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

It has been tested with simulated AI answers, not yet with a paid AI key. Please run it with your own key and check that the topics and the post sound the way you want.

The prompts are at the top of `index.mjs`. They are yours from the template, with the agency's name, description, audience and themes replaced by what the user types.

## What changed from the n8n workflow

- Kept: topics with a rationale and a hook, then the post and an image description, then hashtags.
- New: brand, audience, themes and tone are inputs. The suggested hook now reaches the writing step, which the template mentioned but did not pass on. The agent is told not to invent customers, results or numbers.
- Left out: the schedule, creating the image, and posting to LinkedIn.

## Listing details, if you decide to publish

Go to [druve.ai/build/new](https://druve.ai/build/new) and fill in the five steps. You do not need your own repository.

| Field | Suggested text |
|---|---|
| Name | LinkedIn Post Planner |
| Job title | LinkedIn content writer |
| Description | Describe your brand and your readers. Get three topic ideas and a finished LinkedIn post with hashtags and an image idea. |
| Price | Your choice, or 0 for free |
| Agent code | `https://github.com/lockin2026ethan-pixel/druve-agents/blob/main/linkedin-post-planner/index.mjs` |
| Instructions | Suggest topics that fit the brand, then write one post. Use only the facts given. Do not invent customers, results or numbers. |
| How to use | The text in `sample-input.txt` |
| Can do | Read what you type about your brand. Suggest topics. Write a post, hashtags and an image description. |
| Cannot do | Post to LinkedIn. Create images. Promise reach or leads. |
| Data fetch targets | None |
