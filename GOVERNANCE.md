# Governance

Blinkql is maintained by one person and welcomes contributions from anyone. This page says who decides what, who holds access to the project's sensitive resources, and how that can change.

## Roles

| Role | Who | Responsibilities |
|---|---|---|
| Maintainer | [@Karthik-beta](https://github.com/Karthik-beta) | Sets direction and the roadmap, reviews and merges pull requests, triages issues and security reports, cuts releases, and enforces the [code of conduct](CODE_OF_CONDUCT.md) |
| Contributor | Anyone who opens an issue, discussion or pull request | Follows [CONTRIBUTING.md](CONTRIBUTING.md) and the code of conduct, and discloses AI assistance as it describes |

Decisions are made in the open: in issues, discussions and pull requests. Changes that are hard to reverse get an [Architecture Decision Record](https://github.com/Karthik-beta/Blinkql/wiki/Architecture-Decision-Records). The maintainer makes the final call when there's no agreement, and explains it.

## Access to sensitive resources

| Resource | Who has access |
|---|---|
| GitHub repository (admin, `main` ruleset, settings, security advisories) | @Karthik-beta, with two-factor authentication |
| Repository secrets: `VERCEL_TOKEN` (deploys) and `RELEASE_PLEASE_TOKEN` (release PRs) | @Karthik-beta; workflows read them only on `main` and same-repository pull requests |
| Vercel project that hosts https://blinkql.karthik.nz | @Karthik-beta |
| DNS for `karthik.nz` | @Karthik-beta |
| Private vulnerability reports | @Karthik-beta |

No one else has write access. Every change to `main`, including the maintainer's own, goes through a pull request with passing checks.

## Becoming a maintainer

A contributor who has made sustained, high-quality contributions and reviews can be invited to become a maintainer. New maintainers get the access they need for their role, with two-factor authentication required, and are added to the tables above.

## Continuity

If the maintainer can no longer look after the project, the code, history, issues and wiki stay public under the MIT licence, so anyone can continue it in a fork. The maintainer will hand over repository and hosting access to a trusted contributor if one has stepped up.
