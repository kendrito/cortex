# Indexer cases

Small synthetic sources (written for these tests) for the overload, template, macro-heavy and
header-pairing cases of MASTER-PLAN B.3 and B.8. `test/campaign/cases.test.ts` states what each
case must produce. The json11 corpus (`../cpp/json11`, MIT, see its SOURCE.md) carries the
measured accuracy; `../rust/geo` and `../ts/shop` are small corpora written for the recorded
Rust and TypeScript numbers.

`conversions.cpp` holds calls whose argument types no overload accepts as read (an enum value, a
class with a conversion operator): the resolver must keep an edge to every arity-viable overload
(over-approximation, B.3) rather than drop the call.
