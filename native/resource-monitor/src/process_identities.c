// Read all four identity fields from the same Darwin kernel snapshot.
#include <errno.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/sysctl.h>

// Includes compressed memory and excludes clean shared pages, unlike resident size.
uint64_t t3_physical_footprint(int pid) {
    struct rusage_info_v2 usage;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) return 0;
    return usage.ri_phys_footprint;
}

// Includes reaped children, so work done by short-lived compilers stays with their parent.
int64_t t3_process_cpu_micros(int pid) {
    static mach_timebase_info_data_t timebase;
    if (timebase.denom == 0) mach_timebase_info(&timebase);
    struct rusage_info_v2 usage;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V2, (rusage_info_t *)&usage) != 0) return -1;
    uint64_t ticks = usage.ri_user_time + usage.ri_system_time + usage.ri_child_user_time +
                     usage.ri_child_system_time;
    return (int64_t)((double)ticks * timebase.numer / timebase.denom / 1000);
}

typedef void (*identity_visitor)(void *, int, int, int, int64_t, const char *);

int t3_process_identities(void *context, identity_visitor visit) {
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL};
    for (int attempt = 0; attempt < 3; attempt++) {
        size_t len = 0;
        if (sysctl(mib, 3, NULL, &len, NULL, 0) != 0) return -1;
        len += 32 * sizeof(struct kinfo_proc); // Allow for forks between the two calls.
        struct kinfo_proc *rows = malloc(len);
        if (!rows) return -1;
        if (sysctl(mib, 3, rows, &len, NULL, 0) == 0) {
            for (size_t i = 0; i < len / sizeof(*rows); i++) {
                struct kinfo_proc *row = &rows[i];
                if (row->kp_proc.p_pid <= 0) continue;
                row->kp_proc.p_comm[sizeof(row->kp_proc.p_comm) - 1] = '\0';
                const struct timeval start = row->kp_proc.p_starttime;
                visit(context, row->kp_proc.p_pid, row->kp_eproc.e_ppid, row->kp_eproc.e_pgid,
                      (int64_t)start.tv_sec * 1000000 + start.tv_usec, row->kp_proc.p_comm);
            }
            free(rows);
            return 0;
        }
        int error = errno;
        free(rows);
        if (error != ENOMEM) break;
    }
    return -1;
}
