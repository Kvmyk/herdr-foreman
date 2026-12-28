# Release check
Check that a release is ready, and report what is missing. Does not publish or tag.
When: "is this ready to release", before a version bump.
Parts: tests, build and lint on a clean checkout (low effort); changelog, version numbers and docs agree with the code (medium effort).
Check: the version is the same everywhere it appears; the changelog names every user-visible change.
Ask you: before bumping the version, tagging or publishing; foreman never pushes.
