# Job Fit and Application Kit (draft)

Checks how well a job fits a resume. If the score is 70 or more and the user approves, it writes a cover letter, a recruiter email and resume suggestions.

Prepared from the n8n template [Evaluate job fit and generate application assets from Telegram links](https://n8n.io/workflows/14667), for its creator to review. It is not listed on Druve. Only the creator of the template can decide to publish it.

- [index.mjs](index.mjs): the version that would be published
- [sample-input.txt](sample-input.txt): a fictional resume and job post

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

These commands are for macOS and Linux. If no key is set, the tool only echoes the prompt back and the result is not a real answer.

## What changed from the n8n workflow

- Kept: the fit prompt and the application kit prompt, the 70 point rule, and the approval step before anything is written.
- Changed: the resume and job post are pasted in. Approval is a line, `APPROVE: yes`, added after reading the fit check. The fit check runs again on the approved message, so the score can move a little.
- Left out: opening the job link, Telegram, Pinecone, the Google Sheets tracker, the Drive file and the Gmail draft.
- The agent fetches nothing, stores nothing and sends nothing. The text goes to the AI provider the user chose.

## Listing details, if you decide to publish

Go to [druve.ai/build/new](https://druve.ai/build/new) and fill in the five steps. You do not need your own repository.

| Field | Suggested text |
|---|---|
| Name | Job Fit and Application Kit |
| Job title | Job application assistant |
| Description | Paste your resume and a job post to see how well they match. If it is a good fit and you approve, get a cover letter, a recruiter email and resume suggestions. |
| Price | Your choice, or 0 for free |
| Agent code | `https://github.com/lockin2026ethan-pixel/druve-agents/blob/main/job-fit-application-kit/index.mjs` |
| Instructions | Check the job against the resume first. Write the application kit only when the score is 70 or more and the user has approved. Use only what is in the resume. |
| How to use | The text in `sample-input.txt` |
| Can do | Read the resume and job post you paste. Score the fit with reasons. Write a cover letter, recruiter email and resume suggestions after you approve. |
| Cannot do | Open job links. Apply to jobs or send email. Store your resume. |
| Data fetch targets | None |
