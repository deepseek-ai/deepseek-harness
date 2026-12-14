# Agent Note: Device identity follows the browser profile

Status: implemented
Archived: 2026-12-13

English | [中文](2026-11-20-browser-device-identity.zh.md)

## Problem

A browser reconnects with its Cookie after the Host has lost its runtime Peer. Each browser can have the same owner permissions, so the device directory needs an identifier that survives reconnection.

## Decision

Authentication providers own the Peers they admit. Device Hub tracks their presence independently of device recognition. A deployment selects one recognition source to verify which logins belong to the same device. Stable keys are scoped to that source so two inventories can use the same asset number independently. The default source recognizes a browser profile by a private origin-local key read or created in one IndexedDB transaction. Its authenticated report can arrive after the Peer is already online. Issuers can register their live Peers again after a Hub reload.

## Alternatives considered

**Client-selected public ID.** Every directory reader can see the other device IDs. Deriving a public ID from a private random value lets the browser return to its row without making the public ID sufficient to claim it.

**Require HTTPS for every remote sign-in.** Local networks can still use HTTP. The device directory reports whether the Host listener observed TLS. An upstream TLS terminator can forward the connection to the Host over HTTP.

## Consequences

Browser profiles survive login cookie renewal and sign-in after logout while their site storage remains available. Separate browser configurations have independent profiles. On plain HTTP both login cookies and profile keys are observable in transit.
