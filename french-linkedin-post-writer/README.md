# Post LinkedIn en français (draft)

Give it a subject and what you offer. It writes a LinkedIn post in French, checks it, reviews it as a marketer and returns an improved version.

Prepared from the n8n template [Create and optimize B2B LinkedIn AI posts](https://n8n.io/workflows/18780), for its creator to review. It is not listed on Druve. Only the creator of the template can decide to publish it.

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

It has been tested with simulated AI answers, not yet with a paid AI key. Please run it with your own key and read the French closely, because a few prompt lines were adapted.

The prompts are at the top of `index.mjs`.

## What changed from the n8n workflow

- Kept: the four steps (write, check, marketing review, final version), the French prompts, and the final check of length, closing question and score.
- New: the subject, the services and the reader are inputs. The template always wrote about AI automation.
- Changed: the template asked for at least one number in every post. The agent only uses numbers the user gives, so it does not make one up.
- Left out: posting to LinkedIn and the Telegram messages.

## Listing details, if you decide to publish

Go to [druve.ai/build/new](https://druve.ai/build/new) and fill in the five steps. You do not need your own repository.

| Field | Suggested text |
|---|---|
| Name | Post LinkedIn en français |
| Job title | Rédacteur LinkedIn |
| Description | Donnez un sujet et ce que vous proposez. Recevez un post LinkedIn en français, relu et amélioré. |
| Price | Your choice, or 0 for free |
| Agent code | `https://github.com/lockin2026ethan-pixel/druve-agents/blob/main/french-linkedin-post-writer/index.mjs` |
| Instructions | Write, check and improve one LinkedIn post in French. Use only the numbers given. Do not invent customers or results. |
| How to use | The text in `sample-input.txt` |
| Can do | Read the subject you type. Write, check and improve a post in French. |
| Cannot do | Post to LinkedIn. Promise reach or leads. |
| Data fetch targets | None |
