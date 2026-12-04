# Security

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub security advisories: [Report a vulnerability](https://github.com/Kvmyk/herdr-foreman/security/advisories/new).

Include the foreman version (`foreman --version`), your operating system, the agents involved and the steps to reproduce. Remove secrets from any output.

## Supported versions

Fixes go into the latest release.

## Scope

foreman starts coding agents that run with your user account. [Safety](README.md#safety) describes what is enforced by software and what is only an instruction to an agent. The push guard is documented as a tripwire that can be bypassed; ways around the documented limits are still welcome as reports.
