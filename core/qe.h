/* q-engine: blueprint PDF in, verified measurements out.
 *
 * One engine instance per process (or per WebAssembly module instance).
 * Not thread-safe. The host provides qe_sys_alloc and qe_sys_free. */
#ifndef QE_H
#define QE_H

#include <stddef.h>

/* Supplied by the host. size is the same value on alloc and free. */
void *qe_sys_alloc(size_t size);
void qe_sys_free(void *ptr, size_t size);

const char *qe_version(void);

/* Parse a PDF. The bytes must stay valid until qe_close. Returns the page
 * count, or 0 on failure, in which case qe_error describes it. */
int qe_open(const unsigned char *data, size_t len);
const char *qe_error(void);
void qe_close(void);

/* Measure one zero-based page. wall_weight is the minimum stroke width, in
 * points, of a wall line (0.62 unless you know better). Returns 1 when the
 * sheet is ACCEPTED and 0 when it needs review. qe_result is a JSON report
 * in both cases, valid until the next call. */
int qe_takeoff(int page, double wall_weight);
const char *qe_result(void);
size_t qe_result_len(void);

/* Stroke centerlines of the last page for display: five doubles each,
 * x0 y0 x1 y1 width, in unrotated page points. */
const double *qe_strokes(void);
size_t qe_stroke_count(void);

#endif
