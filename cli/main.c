/* qe: command-line front end for the q-engine core.
 *
 *   qe takeoff plan.pdf [--page N | --all [--lines]] [--wall-weight W]
 *   qe bench plan.pdf [--page N] [--repeat N]
 *   qe check < certificate.txt
 *   qe inflate < records
 *   qe strokes plan.pdf [--page N] > strokes.f64
 *   qe faces
 *   qe version
 *
 * takeoff prints one JSON report (with --all an array, or one report a line
 * with --lines) and exits 0 when every requested sheet was accepted, 2 when
 * any needs review. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "../core/qe.c"

void *qe_sys_alloc(size_t size) { return malloc(size); }
void qe_sys_free(void *ptr, size_t size) {
    (void)size;
    free(ptr);
}

static unsigned char *slurp(const char *path, size_t *len) {
    FILE *f = strcmp(path, "-") ? fopen(path, "rb") : stdin;
    if (!f) return NULL;
    size_t cap = 1 << 16, n = 0;
    unsigned char *data = malloc(cap);
    while (data) {
        n += fread(data + n, 1, cap - n, f);
        if (n < cap) break;
        unsigned char *grown = realloc(data, cap *= 2);
        if (!grown) free(data);
        data = grown;
    }
    if (f != stdin) fclose(f);
    *len = n;
    return data;
}

static double now_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}

static int usage(void) {
    fputs("usage: qe takeoff FILE [--page N | --all [--lines]] [--wall-weight W]\n"
          "       qe bench FILE [--page N] [--repeat N]\n"
          "       qe check < CERTIFICATE\n"
          "       qe inflate < RECORDS\n"
          "       qe strokes FILE [--page N]\n"
          "       qe faces\n"
          "       qe version\n",
          stderr);
    return 64;
}

static int cmd_faces(void) {
    static const char *names[FACES] = {"plan", "ledger", "sketch"};
    if (!bank_init()) return 1;
    printf("{");
    for (int face = 0; face < FACES; face++) {
        printf("%s\"%s\":{", face ? "," : "", names[face]);
        bool first = true;
        for (int ch = 0; ch < ASCII; ch++) {
            const FaceGlyph *g = &face_glyphs[face][ch];
            if (!g->advance) continue;
            printf("%s\"\\u%04x\":{\"advance\":%d,\"strokes\":[", first ? "" : ",", ch, g->advance);
            for (int i = 0; i < g->n; i++)
                printf("%s[%d,%d,%d,%d]", i ? "," : "", g->strokes[i][0], g->strokes[i][1], g->strokes[i][2],
                       g->strokes[i][3]);
            printf("]}");
            first = false;
        }
        printf("}");
    }
    printf("}\n");
    return 0;
}

static int cmd_check(void) {
    size_t len;
    unsigned char *data = slurp("-", &len);
    if (!data) return 1;
    Arena arena = {0};
    bool ok = len <= (size_t)1 << 21 && !memchr(data, 0, len) && certificate_check(&arena, (const char *)data, len);
    arena_release(&arena);
    free(data);
    puts(ok ? "accept" : "reject");
    return ok ? 0 : 1;
}

/* Test hook for the decompressor. Reads records of a 4-byte little-endian
 * length and that many bytes of zlib data; answers each with a 4-byte
 * length (0xffffffff for a refused stream) and the decoded bytes. */
static int cmd_inflate(void) {
    size_t len;
    unsigned char *data = slurp("-", &len);
    if (!data) return 1;
    for (size_t at = 0; at + 4 <= len;) {
        size_t n = data[at] | data[at + 1] << 8 | data[at + 2] << 16 | (size_t)data[at + 3] << 24;
        at += 4;
        if (n > len - at) break;
        /* An exact-size copy, so a tool like ASan sees any read past the end. */
        unsigned char *copy = malloc(n ? n : 1);
        if (!copy) return 1;
        memcpy(copy, data + at, n);
        at += n;
        Arena arena = {0};
        size_t m = 0;
        unsigned char *out = inflate_zlib(&arena, copy, n, (size_t)1 << 26, &m);
        unsigned char head[4] = {255, 255, 255, 255};
        if (out) head[0] = (unsigned char)m, head[1] = (unsigned char)(m >> 8), head[2] = (unsigned char)(m >> 16), head[3] = (unsigned char)(m >> 24);
        fwrite(head, 1, 4, stdout);
        if (out) fwrite(out, 1, m, stdout);
        arena_release(&arena);
        free(copy);
    }
    free(data);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) return usage();
    const char *cmd = argv[1];
    if (!strcmp(cmd, "version")) return printf("q-engine %s\n", qe_version()) < 0;
    if (!strcmp(cmd, "faces")) return cmd_faces();
    if (!strcmp(cmd, "check")) return cmd_check();
    if (!strcmp(cmd, "inflate")) return cmd_inflate();
    if (argc < 3) return usage();
    const char *path = argv[2];
    int page = 0, repeat = 20;
    bool all = false, lines = false;
    double weight = 0.62;
    for (int i = 3; i < argc; i++) {
        if (!strcmp(argv[i], "--all")) all = true;
        else if (!strcmp(argv[i], "--lines")) lines = true;
        else if (!strcmp(argv[i], "--page") && i + 1 < argc) page = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--repeat") && i + 1 < argc) repeat = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--wall-weight") && i + 1 < argc) weight = strtod(argv[++i], NULL);
        else return usage();
    }
    size_t len = 0;
    unsigned char *data = slurp(path, &len);
    if (!data) {
        fprintf(stderr, "qe: cannot read %s\n", path);
        return 1;
    }
    int code = 0;
    if (!strcmp(cmd, "takeoff")) {
        int pages = qe_open(data, len);
        int first = all ? 0 : page, last = all ? (pages ? pages : 1) : page + 1;
        if (all && !lines) putchar('[');
        for (int p = first; p < last; p++) {
            if (!qe_takeoff(p, weight)) code = 2;
            if (p > first && !lines) putchar(',');
            fwrite(qe_result(), 1, qe_result_len(), stdout);
            if (lines) putchar('\n');
        }
        if (!lines) puts(all ? "]" : "");
    } else if (!strcmp(cmd, "bench")) {
        double t0 = now_ms();
        int pages = qe_open(data, len);
        double t1 = now_ms(), best = 1e300, total = 0;
        int accepted = 0;
        for (int i = 0; i < repeat; i++) {
            double a = now_ms();
            accepted = qe_takeoff(page, weight);
            double b = now_ms() - a;
            total += b;
            if (b < best) best = b;
        }
        printf("{\"bytes\":%zu,\"pages\":%d,\"open_ms\":%.3f,\"takeoff_best_ms\":%.3f,\"takeoff_mean_ms\":%.3f,"
               "\"strokes\":%zu,\"accepted\":%s}\n",
               len, pages, t1 - t0, best, repeat > 0 ? total / repeat : 0, qe_stroke_count(),
               accepted ? "true" : "false");
    } else if (!strcmp(cmd, "strokes")) {
        /* Strict reader only: the measured stroke list or nothing. */
        if (!qe_open(data, len)) {
            fprintf(stderr, "%s\n", qe_error());
            code = 2;
        } else {
            Arena out = {0}, tmp = {0};
            Reader reader = {.pdf = &engine.pdf, .out = &out, .tmp = &tmp};
            double box[4] = {0, 0, 0, 0};
            bool ok = read_page(&reader, (size_t)page, box) && !reader.error;
            if (ok) {
                fwrite(box, sizeof(double), 4, stdout);
                fwrite(reader.lines, sizeof(Line), reader.size, stdout);
            } else {
                fprintf(stderr, "%s\n", reader.error ? reader.error : "Invalid or unreadable PDF");
                code = 2;
            }
            arena_release(&out);
            arena_release(&tmp);
        }
    } else
        code = usage();
    qe_close();
    free(data);
    return code;
}
