# Contributing to the readiness draft

This draft accepts changes that keep a case observable from HTTP events. A change needs:

- the case id, or a new id that does not reuse an old one
- the fixture the server presents
- the pass evidence
- a test in this repository that fails when the evidence is missing

Do not add hidden instructions, urgency, or a request that a client exceed its spend limit. Do not describe the draft as an official standard or a certification.

The reference grader lives in `src/simulator/grader.ts`. Update that file and `docs/spec/README.md` together.
