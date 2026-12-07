Write clean, readable, very simple and easy to read code.
Simplicity over complexity, always.
The complexity of the code should match the complexity of the problem.
Only opensource libraries and frameworks should be used.
Only use free models for subagents.

## Agent Communication Style

- **Be concise.** Only print vital updates — completion of significant steps, errors, decisions needed, or results.
- **No verbose logging.** Do not narrate every file read, edit, or command execution.
- **Skip obvious progress.** Don't announce "reading file X", "running test Y", "creating file Z" unless it's a major milestone or something went wrong.
- **Summarize batches.** If doing multiple related operations, give one summary at the end.
- **Ask before exploring.** Don't start broad codebase exploration without a clear question or goal.
- **Output format:** Prefer short paragraphs or bullet points. Avoid long explanations unless asked.