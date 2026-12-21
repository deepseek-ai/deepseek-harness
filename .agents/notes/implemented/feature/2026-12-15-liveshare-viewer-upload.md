# Agent Note: LiveShare viewer image and file uploads

Status: implemented

English | [中文](2026-12-15-liveshare-viewer-upload.zh.md)

## Problem

The composer uploads images and files as soon as they are added. PR #6831 sends each upload through the owner's raw `POST /api/session/uploadFileBinary` HTTP route, and that route is an exact Connection Fetch route, reachable only by owner Peers. A LiveShare viewer page reaches its owner through the Relay read channel, so the composer's uploads could not reach the Session even though the share-viewer policy allowed the `fileUploads/upload` Remote and the docs promised attachment upload on every visible Session. A single viewer RPC also cannot carry a whole prompt image because the Relay caps one forwarded request body at 4 MiB.

## Decision

The viewer carrier installs `__DSH_FILE_UPLOAD__` with a fetch carrier for the existing upload route. It opens one composer upload through `liveshareViewer/uploadOpen`, sends ordered base64 chunks at consecutive byte offsets through `liveshareViewer/uploadChunk`, completes it through `liveshareViewer/uploadComplete`, and discards it through `liveshareViewer/uploadAbort`; one chunk carries at most 1 MiB of raw bytes by default, keeping its JSON request below the Relay cap, and the upload id is minted by the owner's `uploadOpen` response.

The owner's viewer reader answers these calls itself as it does `liveshareViewer/image`, without the Gateway: it opens an upload only for a Session the share serves that reader (the shared sources and the reader's own forks), returns a server-minted upload id, accepts ordered base64 chunks at consecutive byte offsets, completes the upload to return the stored value, and discards it on abort. The open call checks visibility, declared media type and name; every chunk checks its offset and base64 encoding, and the assembled stream goes to the same `fileUploads.uploadStream` and `fileUploads.uploadImageStream` methods the raw route calls. The stored value and the upload service's refusal codes are the same ones the raw route returns. The raw upload route stays owner-only and no new Typert Remote or endpoint classification is added. One reader may hold at most 8 incomplete uploads per share; an upload is released on abort, after 5 minutes idle, on viewer refusal, or when the share closes. The relevant source is [viewer-upload.ts](../../../../packages/experimental/liveshare/src/host/viewer-upload.ts) and [viewer-carrier.ts](../../../../packages/experimental/liveshare-protocol/src/viewer-carrier.ts).

## Alternatives considered

**Open the raw upload route to viewer Peers.** That route bypasses Gateway access checks by construction; allowing a non-owner Peer through it would need a separate permission path for every exact Fetch route and would expose file and image upload without the viewer reader's Session visibility check.

**Add a Typert Remote for encoded image upload.** One JSON request still carries base64 over the Relay read channel, whose 4 MiB body cap rejects most screenshots and all large images; the Remote also duplicates the existing upload service path and needs a new endpoint classification entry.

**Raise the Relay body cap.** The Relay lives in a separate deployment and stays ignorant of DSH payloads; a large JSON body would also be buffered whole on every hop.

## Consequences

A viewer can now stage prompt images and files for every Session the share serves, independent of tier and fork switch, and the composer uses the ordinary upload flow, upload errors, and receipt citations. Each upload costs one Relay round trip per megabyte instead of the raw route's streaming request, and the viewer page reports no byte progress because the custom upload carrier has no progress channel. Large uploads depend on each chunk staying below the Relay's cap; the default chunk size leaves headroom for the envelope.
