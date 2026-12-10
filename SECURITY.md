# Security Policy

## Supported versions

Security fixes are released for the latest minor version of `@ssojet/express`.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Report it privately through GitHub:
<https://github.com/ssojet/ssojet-express/security/advisories/new>

Include the affected version, a description, and steps to reproduce. We aim to
acknowledge a report within 3 business days and will keep you updated until it
is fixed and released.

## Scope

This package is a thin adapter over `@ssojet/server-js`. Issues in the OIDC
engine itself (token verification, session encryption, `returnTo` validation)
should be reported to [ssojet-server-js](https://github.com/ssojet/ssojet-server-js/security/advisories/new).
Both are in scope for our disclosure process.
