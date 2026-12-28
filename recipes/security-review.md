# Security review
Look for security holes in a part of the code, and propose fixes without changing anything.
When: "check X for security holes", "audit the auth code".
Parts: auth and sessions (strong model, high effort); input handling and injection (another vendor if you have one); dependencies and secrets (cheaper model, low effort).
Check: nothing is implemented before approval; each proposal names a file, the risk and the fix.
Ask you: before touching anything that handles real credentials or production data.
