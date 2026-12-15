/* wasm_rt.c: everything the WebAssembly build has underneath it.
 *
 * No libc and no imports: the module is self-contained. Memory is one
 * address-ordered free list over the linear heap. The engine asks for a few
 * large arena blocks and always returns them with their exact size, so
 * blocks need no headers and neighbors coalesce on release. */
#include <stddef.h>
#include <stdint.h>

#define EXPORT(name) __attribute__((export_name(#name))) name

void *memcpy(void *restrict dst, const void *restrict src, size_t n) {
    return __builtin_memcpy(dst, src, n); /* memory.copy */
}

void *memmove(void *dst, const void *src, size_t n) {
    return __builtin_memmove(dst, src, n); /* memory.copy */
}

void *memset(void *dst, int c, size_t n) {
    return __builtin_memset(dst, c, n); /* memory.fill */
}

enum { PAGE = 65536, ALIGN = 16, GROW = 1 << 20 };

typedef struct Span {
    size_t size;
    struct Span *next;
} Span;

extern unsigned char __heap_base;
static Span *spans;
static int started;

static size_t rounded(size_t size) {
    return size < ALIGN ? ALIGN : (size + ALIGN - 1) & ~(size_t)(ALIGN - 1);
}

void qe_sys_free(void *ptr, size_t size) {
    if (!ptr) return;
    Span *block = ptr, **link = &spans, *prev = NULL;
    block->size = rounded(size);
    while (*link && *link < block) {
        prev = *link;
        link = &prev->next;
    }
    block->next = *link;
    *link = block;
    if (block->next && (char *)block + block->size == (char *)block->next) {
        block->size += block->next->size;
        block->next = block->next->next;
    }
    if (prev && (char *)prev + prev->size == (char *)block) {
        prev->size += block->size;
        prev->next = block->next;
    }
}

static int grow(size_t size) {
    size_t pages = (size + PAGE - 1) / PAGE;
    size_t old = __builtin_wasm_memory_grow(0, pages);
    if (old == (size_t)-1) return 0;
    qe_sys_free((void *)(old * PAGE), pages * PAGE);
    return 1;
}

void *qe_sys_alloc(size_t size) {
    if (!size || size > (size_t)1 << 31) return NULL;
    size = rounded(size);
    if (!started) {
        started = 1;
        size_t base = ((size_t)&__heap_base + ALIGN - 1) & ~(size_t)(ALIGN - 1);
        size_t top = __builtin_wasm_memory_size(0) * PAGE;
        if (top > base + ALIGN) qe_sys_free((void *)base, (top - base) & ~(size_t)(ALIGN - 1));
    }
    for (int attempt = 0; attempt < 3; attempt++) {
        for (Span **link = &spans; *link; link = &(*link)->next) {
            Span *block = *link;
            if (block->size < size) continue;
            if (block->size == size) *link = block->next;
            else {
                Span *rest = (Span *)((char *)block + size);
                rest->size = block->size - size;
                rest->next = block->next;
                *link = rest;
            }
            return block;
        }
        /* Ask for headroom first, then for exactly what is needed. */
        if (!grow(attempt == 0 && size < GROW ? GROW : size)) {
            if (attempt) return NULL;
        }
    }
    return NULL;
}

/* For the host to place a PDF inside linear memory. */
void *EXPORT(qe_alloc)(size_t size) { return qe_sys_alloc(size); }
void EXPORT(qe_free)(void *ptr, size_t size) { qe_sys_free(ptr, size); }
