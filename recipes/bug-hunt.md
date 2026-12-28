# Bug hunt
Find the cause of a bug before anyone fixes it.
When: "X sometimes fails", "users report Y", a failing test with no obvious reason.
Parts: follow the code path and its error handling (strong model, high effort); list which cases the tests miss and how to reproduce (medium effort).
Check: run the failing test or the reproduction before and after a fix; the full test command must pass.
Ask you: when two likely causes remain, or the fix changes behavior others depend on.
