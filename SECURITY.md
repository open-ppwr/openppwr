# Security policy

## Supported versions

| Version | Security updates |
| --- | --- |
| `2.x` | Receives fixes, security fixes included |
| `1.x` | Receives no fixes, security fixes included, from the release of `2.0.0` (decision D-AI-116) |
| `0.2.x` beta | Not supported — superseded by `1.0.0` |
| `0.1.x` beta | Not supported — superseded by `0.2.x` before any public release |
| Earlier private development versions | Not supported |

Support means Attentus will assess validated security defects and publish fix
or mitigation guidance when appropriate. No remediation deadline is promised for
Community unless a separate written support agreement applies, and nothing here
is a support commitment for anything other than a security report — `SUPPORT.md`
states that other side plainly. The one response target this project publishes is
the triage target below, and it is a target for answering you, not for fixing the
defect.

From the release of `2.0.0` only `2.x` receives fixes, security fixes included. `1.x` receives none, and a vulnerability found in `1.x` is fixed in `2.x` only. An installation of `1.x` that needs a fix upgrades; the path starts from `1.4.0` (`docs/release/UPGRADE_NOTES_2.0.0.md`).

## Accounts and services in 2.0.0

Each person has a named account in one of six staff roles; a tenant administrator creates, blocks and renews them, so the audit chain records
who acted. Creating accounts, rotating credentials, supplier accounts, the background assessor and the verifier each run on a database role of their own that
holds the few functions it needs and nothing else, with a password that must differ from every other. A background assessment is valid only after the
verifier, a second service on a second role, has computed it again and found it identical; a taken-over assessor alone cannot leave a valid false result. Residual risk, accepted by the owner of the project (AR-AI-19): whoever takes over the verifier service alone can read the data of the companies, keep reviews blocked, falsify counters and messages, add text to the history of gaps, and freeze a review with a PASS that was true on the day of the assessment and is out of date by the passage of time at the moment of the freeze (for example an expired mandate); the dossier states the date of the assessment. Whoever takes over the assessor alone can read the data of the companies and stop assessments. Whoever takes over both services, or the whole server, can change results. The reviews of this release were carried out by AI agents, not by people. (`docs/release/KNOWN_LIMITATIONS.md`). The product has had no assessment of its security by anyone outside
Attentus; `docs/release/KNOWN_LIMITATIONS.md` says so.

## Reporting a vulnerability

Report suspected vulnerabilities privately to `security@openppwr.eu`. That is the
address the website publishes, the address on the imprint, and the address to
prefer.

`office@attentus.pl` reaches the same people and no report sent there is turned
away. It is named here rather than replaced because this file previously gave it
as the only reporting address, and an address a researcher already holds should
not stop working the day a policy is tidied.

Do not open a public issue before coordinated disclosure. Include:

- affected component and exact version or commit;
- safe reproduction steps using synthetic data;
- expected impact and affected security boundary;
- known mitigations, if any;
- preferred contact details for follow-up.

Never include live credentials, customer data, uploads, dumps, private keys or
private-infrastructure details. Do not test systems, tenants or accounts you do
not own or have explicit authorization to assess.

## Triage targets

| Severity | Target for the first substantive response |
| --- | --- |
| Critical | typically 24–72 hours |
| High | typically 7 days |
| Medium | typically 30 days |

These are the same targets the website publishes, and they are stated here because
a disclosure policy that is quieter than the marketing page is the wrong way round:
a researcher should be able to read what to expect from the file that ships with
the software rather than from a page they may never visit.

A target is what it says. It is an intention to reach the report, assess it and
tell you what we found, measured from receipt. It is not a remediation deadline,
not a fix date, and not an availability commitment — the supported-versions
paragraph above still governs what happens after triage, and it promises
assessment and guidance rather than a schedule.

Disclosure timing will be coordinated with reporter after validation. Public
advisories will avoid exploit-enabling detail until reasonable mitigation is
available.

This policy does not authorize access to third-party systems, privacy violations
or disruption of service.
