---
description: "Cross-process exclusion by lock path for Host packages: taken without waiting, and released by the kernel when the holder gives it up or its process ends. Session persistence backends hold their write locks through it."
kind: "package-library"
---

# @deepseek-ai/dsh-file-lock

English | [中文](README.zh.md)

## Summary

`dsh-file-lock` gives Host packages a lock that cannot outlive its holder. `FileLock.tryAcquire` takes the lock of a path without waiting and returns `undefined` while another holder has it. The kernel gives the lock up when the holder releases it or its process ends, so callers never expire or take over a lock. POSIX locks the file with `flock(2)`; Windows holds a named semaphore derived from the path. For a short read-modify-write cycle that should wait its turn, use `withFileLock` from `dsh-atomic-write` instead.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to use it

Use `FileLock` when one process must own a directory or file for as long as it works on it, and another process must be able to tell at once whether that owner is still running. The JSONL and SQLite Session persistence backends hold one lock per Session for the life of a write handle, so a second process cannot write the same Session and a crashed writer blocks nobody.

### Taking a lock

```ts
import { FileLock } from '@deepseek-ai/dsh-file-lock'

declare const work: () => Promise<void>

const lock = await FileLock.tryAcquire('/home/u/.dsh/sessions/work/s1/session.lock')
if (lock !== undefined) {
  try {
    await work()
  } finally {
    await lock.release()
  }
}
```

`tryAcquire` resolves to the held lock, or to `undefined` while another holder has the path. Two acquisitions of one path exclude each other across processes and inside one process. The directory of the lock path must exist. POSIX creates an empty lock file when none exists and leaves it in place on release; Windows creates no file. `release` may be called more than once.

### Choosing between this lock and `withFileLock`

[`dsh-atomic-write`](../atomic-write/README.md) exports `withFileLock`, a different lock for a different job.

| | `FileLock` | `withFileLock` |
|---|---|---|
| Held for | As long as the caller keeps it, up to the life of the process | One operation |
| While another holder has it | Returns `undefined` at once | Waits, then fails with `FILE_LOCK_TIMEOUT` |
| After the holder's process ends | Free at once, because the kernel released it | The next writer removes the lock file after probing the recorded PID |
| On disk | POSIX: an empty lock file that is never removed. Windows: nothing | `<filename>.lock` holding the holder's PID, removed on release |

### Failures to plan for

On POSIX `tryAcquire` rejects with a Node system error when the lock file cannot be opened, locked, or read back; a missing directory rejects with `ENOENT`. On Windows a failed Win32 call rejects with an error of the same form whose `win32Code` is the Win32 error code. A POSIX host needs the prebuilt [`node-addon-system`](../../../native/system/README.md) addon for its platform; without it `tryAcquire` rejects.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The lock is a kernel object owned by one open descriptor or handle. Closing it, by `release` or by the end of the process, is the only way the lock is given up.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `FileLock`: the POSIX acquisition and the platform choice |
| [`src/win32.ts`](src/win32.ts) | The Windows semaphore calls, bound through Koffi on first use |

### POSIX acquisition

`tryAcquire` opens the lock file and takes a non-blocking exclusive `flock(2)` on the descriptor through `@deepseek-ai/node-addon-system/flock`. `EAGAIN` and `EWOULDBLOCK` mean another descriptor holds the lock. A `flock` lock belongs to the opened file, not to its path, so a file that was removed or replaced between the open and the lock would leave the caller holding a lock nobody else can see. The acquisition therefore compares the device and inode of the locked descriptor with the file now at the path, and starts over when they differ. It makes three passes at most and reports a path that changed on every pass as held.

Release closes the descriptor and keeps the file. Removing it would let a later acquirer lock a new file while a holder of the removed one is still running.

### Windows acquisition

`tryAcquire` creates the semaphore `Local\dsh-session-lock-<sha256 of the lowercased absolute path>` with count 1 and waits on it with a zero timeout. A timed-out wait means another handle holds it. The object has no file-system presence, so the lock's directory can be read, searched, and removed while the lock is held, and the object is destroyed when its last handle closes. Release restores the count and closes the handle.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages for the consumers of the lock and the parts it is built from.

- [JSONL Session persistence](../../session/session-persistence-jsonl/README.md) — holds one lock per Session while a write handle is open.
- [SQLite Session persistence](../../session/session-persistence-sqlite/README.md) — holds the same lock for its Session artifacts and legacy import.
- [Native system addon](../../../native/system/README.md) — supplies the asynchronous `flock(2)` call.
- [Atomic file writes](../atomic-write/README.md) — `withFileLock`, the waiting lock for one read-modify-write cycle.
- [util group map](../README.md) — the utility family this package belongs to.

-----

<a id="model-experience"></a>
## Model Experience

None, as this is a cross-process locking primitive that registers nothing model-facing.

#### KV Cache effect

Nothing here enters a request prefix, so provider cache reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These limits define where the package is not the right tool. They are current package constraints, not a task backlog.

- **No waiting acquisition** — `tryAcquire` reports a held lock at once. A caller that should wait retries on its own schedule.
- **A stalled holder keeps the lock** — nothing expires or takes over a lock, so a process that hangs while holding one blocks other acquirers until it exits. On POSIX, removing the lock file frees the path for the next acquirer while the stalled holder keeps its lock on the removed file.
- **One host** — the Windows semaphore exists on one machine, and POSIX exclusion between hosts that share a network file system depends on that file system's `flock(2)` support, which NFSv3 does not provide reliably.
- **One Windows login session** — the semaphore name is in the `Local\` namespace, so processes of different login sessions on one machine do not exclude each other.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The Windows semaphore name keeps the prefix `dsh-session-lock`. Released Session persistence versions hold their write locks under that name, and a version with another name would not exclude them.

</details>
