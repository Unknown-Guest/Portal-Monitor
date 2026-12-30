// The processor, memory and drive tests for the USB system. One command a line in, JSON lines out,
// the same words as the Windows helper. Drives are only ever opened for reading.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <linux/fs.h>

#define MAXT 256
static int cpus;

static double seconds_now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static void progress(double done, double left) {
    if (left < 0) printf("{\"progress\":%.1f,\"left\":null}\n", done > 1 ? 100 : done * 100);
    else printf("{\"progress\":%.1f,\"left\":%.0f}\n", done > 1 ? 100 : done * 100, left);
    fflush(stdout);
}

/* ---------- processor: the same sums, which must always give the same answer ---------- */
static uint64_t mix(uint64_t x) { x ^= x >> 30; x *= 0xBF58476D1CE4E5B9ULL; x ^= x >> 27; x *= 0x94D049BB133111EBULL; return x ^ (x >> 31); }
#define N 96
static uint64_t work(int seed) {
    double a[N * N], b[N * N];
    uint64_t total = mix((uint64_t)seed + 1);
    for (int i = 0; i < N * N; i++) { a[i] = (double)(mix(total + i) >> 11) / 9007199254740992.0; b[i] = a[i] * 0.5 + i; }
    for (int i = 0; i < N; i++)
        for (int j = 0; j < N; j++) {
            double sum = 0;
            for (int k = 0; k < N; k++) sum += a[i * N + k] * b[k * N + j];
            uint64_t bits;
            memcpy(&bits, &sum, 8);
            total = total * 31 + bits;
        }
    for (int i = 0; i < 20000; i++) total = mix(total + i);
    return total;
}

static uint64_t expected[16];
static double cpu_end;
static atomic_long cpu_errors, cpu_rounds;
static atomic_int failed[MAXT];

static void *cpu_thread(void *arg) {
    int t = (int)(intptr_t)arg;
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(t, &set);
    int pinned = pthread_setaffinity_np(pthread_self(), sizeof set, &set) == 0;
    for (int i = t; seconds_now() < cpu_end; i++) {
        if (work(i % 16) != expected[i % 16]) { atomic_fetch_add(&cpu_errors, 1); if (pinned) failed[t] = 1; }
        atomic_fetch_add(&cpu_rounds, 1);
    }
    return 0;
}

static void cpu(int seconds) {
    pthread_t threads[MAXT];
    for (int i = 0; i < 16; i++) expected[i] = work(i);
    cpu_errors = cpu_rounds = 0;
    memset(failed, 0, sizeof failed);
    double start = seconds_now();
    cpu_end = start + seconds;
    int made = 0;
    while (made < cpus && pthread_create(&threads[made], 0, cpu_thread, (void *)(intptr_t)made) == 0) made++;
    while (seconds_now() < cpu_end) { usleep(500000); double gone = seconds_now() - start; progress(gone / seconds, seconds - gone > 0 ? seconds - gone : 0); }
    for (int i = 0; i < made; i++) pthread_join(threads[i], 0);
    printf("{\"done\":true,\"errors\":%ld,\"rounds\":%ld,\"threads\":%d,\"cores\":[", (long)cpu_errors, (long)cpu_rounds, made);
    for (int i = 0, first = 1; i < made; i++) if (failed[i]) { printf("%s%d", first ? "" : ",", i); first = 0; }
    printf("]}\n");
}

/* ---------- memory: patterns written to as much free memory as is safe to take, then read back ---------- */
static const char *patterns[] = { "all zeros", "all ones", "alternating bits", "alternating bits reversed", "own address", "random data", "one moving bit", "one moving gap" };
#define PATTERNS 8
static uint64_t pattern(int kind, uint64_t at, int pass) {
    switch (kind) {
        case 0: return 0;
        case 1: return ~0ULL;
        case 2: return 0x5555555555555555ULL;
        case 3: return 0xAAAAAAAAAAAAAAAAULL;
        case 4: return at;
        case 5: return mix(at + (uint64_t)pass * 0x632BE59BD9B4E019ULL);
        case 6: return 1ULL << ((at + pass) & 63);
        default: return ~(1ULL << ((at + pass) & 63));
    }
}

static uint64_t *memory;
static size_t words;
static int job_kind, job_pass, job_reading, job_threads;
static atomic_long ram_errors;
static atomic_uint_fast64_t flipped;
static atomic_int found[PATTERNS];

static void *ram_thread(void *arg) {
    size_t t = (size_t)(intptr_t)arg, from = words * t / job_threads, to = words * (t + 1) / job_threads;
    volatile uint64_t *m = memory;
    if (!job_reading) { for (size_t i = from; i < to; i++) m[i] = pattern(job_kind, i, job_pass); }
    else for (size_t i = from; i < to; i++) {
        uint64_t difference = m[i] ^ pattern(job_kind, i, job_pass);
        if (difference) { atomic_fetch_add(&ram_errors, 1); atomic_fetch_or(&flipped, difference); found[job_kind] = 1; }
    }
    return 0;
}

static long long meminfo(const char *key) {
    FILE *f = fopen("/proc/meminfo", "r");
    char line[128];
    long long kb = 0;
    while (f && fgets(line, sizeof line, f)) if (!strncmp(line, key, strlen(key))) { sscanf(line + strlen(key), " %lld", &kb); break; }
    if (f) fclose(f);
    return kb * 1024;
}

static void ram(int limit, int passes) {
    long long total = meminfo("MemTotal:"), free_now = meminfo("MemAvailable:");
    long long keep = total / 16 > (512LL << 20) ? total / 16 : 512LL << 20;
    long long target = free_now - keep;
    if (limit > 0 && target > ((long long)limit << 20)) target = (long long)limit << 20;
    if (target < (64LL << 20)) { printf("{\"error\":\"Not enough free memory\"}\n"); return; }
    void *got = mmap(0, target, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (got == MAP_FAILED) { printf("{\"error\":\"Not enough free memory\"}\n"); return; }
    memory = got;
    words = target / 8;
    ram_errors = 0;
    flipped = 0;
    memset(found, 0, sizeof found);
    job_threads = cpus;
    int steps = passes * PATTERNS * 2, step = 0;
    double start = seconds_now();
    for (int pass = 0; pass < passes; pass++)
        for (int kind = 0; kind < PATTERNS; kind++)
            for (int reading = 0; reading < 2; reading++) {
                /* On the last pass of a long test, leave one pattern sitting to catch cells that fade. */
                if (reading && passes > 1 && pass == passes - 1 && kind == 3)
                    for (int s = 0; s < 60; s++) { sleep(1); progress((double)step / steps, -1); }
                job_kind = kind; job_pass = pass; job_reading = reading;
                pthread_t threads[MAXT];
                int made = 0;
                while (made < job_threads && pthread_create(&threads[made], 0, ram_thread, (void *)(intptr_t)made) == 0) made++;
                for (int t = made; t < job_threads; t++) ram_thread((void *)(intptr_t)t);
                for (int t = 0; t < made; t++) pthread_join(threads[t], 0);
                step++;
                progress((double)step / steps, (seconds_now() - start) / step * (steps - step));
            }
    int bits = __builtin_popcountll(flipped);
    printf("{\"done\":true,\"errors\":%ld,\"tested\":%lld,\"total\":%lld,\"bits\":%d,\"patterns\":[", (long)ram_errors, (long long)words * 8, total, bits);
    for (int k = 0, first = 1; k < PATTERNS; k++) if (found[k]) { printf("%s\"%s\"", first ? "" : ",", patterns[k]); first = 0; }
    printf("]}\n");
    munmap(got, target);
}

/* ---------- drives: every block read, nothing written ---------- */
static void read_drive(const char *path, long long limit_mb) {
    int fd = open(path, O_RDONLY | O_DIRECT);
    if (fd < 0) fd = open(path, O_RDONLY);
    if (fd < 0) { printf("{\"error\":\"The drive could not be opened\"}\n"); return; }
    uint64_t length = 0;
    struct stat info;
    if (ioctl(fd, BLKGETSIZE64, &length) != 0 && fstat(fd, &info) == 0) length = info.st_size;
    if (!length) { printf("{\"error\":\"Could not size the drive\"}\n"); close(fd); return; }
    long long end = limit_mb > 0 && (long long)length > (limit_mb << 20) ? limit_mb << 20 : (long long)length;
    const size_t size = 4 << 20;
    void *buffer;
    if (posix_memalign(&buffer, 4096, size)) { printf("{\"error\":\"Not enough free memory\"}\n"); close(fd); return; }
    long long at = 0, where[5];
    int bad = 0, slow = 0, noted = 0;
    double start = seconds_now(), told = 0;
    while (at < end && bad < 100) {
        size_t want = end - at < (long long)size ? (size_t)(end - at) : size;
        double before = seconds_now();
        /* O_DIRECT wants whole blocks; asking for a full buffer at the end just reads short. */
        ssize_t got = pread(fd, buffer, size, at);
        if (got > 0 && seconds_now() - before > 1) slow++;
        if (got <= 0) { bad++; if (noted < 5) where[noted++] = at >> 30; got = want; }
        at += got > (ssize_t)want ? (ssize_t)want : got;
        double gone = seconds_now() - start;
        if (gone - told >= 1) { told = gone; progress((double)at / end, gone / at * (end - at)); }
    }
    printf("{\"done\":true,\"errors\":%d,\"read\":%lld,\"total\":%llu,\"slow\":%d,\"at\":[", bad, at, (unsigned long long)length, slow);
    for (int i = 0; i < noted; i++) printf("%s%lld", i ? "," : "", where[i]);
    printf("]}\n");
    free(buffer);
    close(fd);
}

int main(void) {
    char line[512], path[256];
    cpus = (int)sysconf(_SC_NPROCESSORS_ONLN);
    if (cpus < 1) cpus = 1;
    if (cpus > MAXT) cpus = MAXT;
    while (fgets(line, sizeof line, stdin)) {
        int a, b;
        long long limit;
        if (sscanf(line, "cpu %d", &a) == 1) cpu(a);
        else if (sscanf(line, "ram %d %d", &a, &b) == 2) ram(a, b);
        else if (sscanf(line, "read %255s %lld", path, &limit) == 2 && !strncmp(path, "/dev/", 5)) read_drive(path, limit);
        else printf("{\"error\":\"Unknown test\"}\n");
        fflush(stdout);
    }
    return 0;
}
