/* qe.c: the whole engine as one translation unit.
 *
 * Freestanding C11: no libc, no libm, no operating system. The host supplies
 * two functions, qe_sys_alloc and qe_sys_free, plus memcpy/memmove/memset.
 * The same source builds the native command-line tool and the WebAssembly
 * module, and both produce bit-identical results. */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "base.c"
#include "wide.c"
#include "inflate.c"
#include "pdf.c"
#include "content.c"
#include "cluster.c"
#include "glyphs.c"
#include "units.c"
#include "geometry.c"
#include "measure.c"
#include "planar.c"
#include "cert.c"
#include "check.c"
#include "engine.c"
