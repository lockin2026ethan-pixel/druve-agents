# Resume Market Gap Coach (draft)

Compares a resume with several job posts, names the skills that keep coming up missing, and writes a 30-day plan.

Prepared from the n8n template [Analyze your resume against LinkedIn jobs](https://n8n.io/workflows/15420), for its creator to review. It is not listed on Druve. Only the creator of the template can decide to publish it.

- [index.mjs](index.mjs): the version that would be published
- [sample-input.txt](sample-input.txt): a fictional resume and four fictional job posts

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

These commands are for macOS and Linux. If you see a score of 65 with "Skill A", "Skill B" and "...", no key was set: the tool echoed the example from the prompt and no AI model was used.

## How the readiness score works

The model estimates it. The original prompt asks for a `readiness_score` and does not define a formula, so the number can change between runs and between models. The output labels it as the model's estimate. The repeated missing skills are the more useful part.

## What changed from the n8n workflow

- Kept: the career coach prompt, word for word.
- Changed: the resume and job posts are pasted in.
- Left out: the job search, Google Drive, Google Sheets and Telegram steps.
- The agent fetches nothing and stores nothing. The text goes to the AI provider the user chose.

## Listing details, if you decide to publish

Go to [druve.ai/build/new](https://druve.ai/build/new) and fill in the five steps. You do not need your own repository.

| Field | Suggested text |
|---|---|
| Name | Resume Market Gap Coach |
| Job title | Career coach |
| Description | Paste your resume and 3 to 10 job posts. See which skills keep coming up missing and get a 30-day plan to close the gaps. |
| Price | Your choice, or 0 for free |
| Agent code | `https://github.com/lockin2026ethan-pixel/druve-agents/blob/main/resume-market-gap-coach/index.mjs` |
| Instructions | Compare the resume with all the job posts together. Name only skills that repeat across posts and are missing from the resume, then write a four-week plan. |
| How to use | The text in `sample-input.txt` |
| Can do | Read the resume and job posts you paste. Find skills missing across several posts. Write a 30-day plan. |
| Cannot do | Fetch job posts or profiles. Store your resume. Apply to jobs or message anyone. |
| Data fetch targets | None |
