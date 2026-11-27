#include "dsh_frame_forwarding.h"

/* Swift cannot import the SDK event's 16 KiB fixed-size C array. */
static inline const char *dsh_app_cast_event_text(const dsh_frame_forwarding_event *event) {
    return event->text;
}

#include <libproc.h>
#include <stdio.h>
#include <string.h>

static inline int dsh_app_cast_process_matches(pid_t pid, const char *expected) {
    struct proc_bsdinfo info = {0};
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return 0;
    char actual[64];
    snprintf(actual, sizeof(actual), "%llu:%llu", info.pbi_start_tvsec, info.pbi_start_tvusec);
    return strcmp(actual, expected) == 0;
}

/* Writes the start time that dsh_app_cast_process_matches compares; returns 0 when the process is gone. */
static inline int dsh_app_cast_process_start(pid_t pid, char *start, size_t capacity) {
    struct proc_bsdinfo info = {0};
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return 0;
    int written = snprintf(start, capacity, "%llu:%llu", info.pbi_start_tvsec, info.pbi_start_tvusec);
    return written > 0 && (size_t)written < capacity;
}
