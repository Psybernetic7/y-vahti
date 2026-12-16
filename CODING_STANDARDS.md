# Coding standards

Judgement calls for review. Ruff, pyright, `tsc` and the tests already enforce formatting, imports, line length, types, the ADR 0001 wall-clock ban and schema freshness, so leave those to them.

## The contract

- **Wire behaviour is documented in the same change.** A change to what crosses the wire updates `schemas/README.md`: a field, an endpoint, a status code, when a value is null, what a mode does. The generated schemas only describe shapes. The README is the frontend's only account of behaviour, and the schema test can't tell when its prose goes stale.
- **A response a client reads has a model in `contracts.py`.** Some endpoints still return bare dicts. Leave unchanged ones alone, but a change that adds a response, or changes the shape of one, gives it a model so it reaches the generated schemas.

## Domain language

- **Code, comments and test names use `GLOSSARY.md` terms**, never a synonym from an entry's _Avoid_ list: "stall", not "hut"; "Ambient Weather", not bare "weather". A domain noun the glossary lacks is a gap to note for `/domain-modeling`, not a hard violation. `docs/agents/domain.md` has the full rule.

## Tests

- **A test can fail.** It picks its subject by setup, never by the property it asserts. Sorting Tracks by wind chill and then asserting the first is colder proves nothing.
- **A figure in a comment is asserted, or it isn't there.** Coordinates, temperatures and time gaps quoted in scenario comments go stale silently when the Cold Map or the stalls move.
