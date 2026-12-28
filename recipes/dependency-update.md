# Dependency update
Update dependencies in small, tested steps.
When: "update dependencies", an audit warning, a major version behind.
Parts: list outdated and vulnerable packages with their changelog notes (low effort); one worker per risky major upgrade, patch and minor ones together (medium effort).
Check: install, build and the full tests pass after each step; the lock file changes only for the packages named.
Ask you: before a major upgrade, a new dependency, or a change of license.
