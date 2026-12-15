/* units.c: architectural notation to exact rationals.
 *
 * Lengths are positive and in inches. A scale is the model to paper ratio.
 * The grammar is deliberately narrow:
 *
 *   number    := digits{1,7} [ "." digits{1,5} ]
 *              | digits{1,7} " " digits{1,5} "/" digits{1,5}
 *              | digits{1,5} "/" digits{1,5}
 *   imperial  := digits{1,7} ("'" | "FT") [ ["-"] number ('"' | "IN") ]
 *              | number ('"' | "IN")
 *   metric    := number ("MM" | "CM" | "M")
 *   scale     := ["SCALE" [":"]] ( digits{1,6} ":" digits{1,6} | length "=" length )
 *
 * with at most one blank between tokens. Anything else is refused. */

typedef struct { const char *s, *end; } Cursor;

static int u_digits(Cursor *c, int limit, u64 *value) {
    const char *s = c->s;
    u64 v = 0;
    int n = 0;
    while (s < c->end && (unsigned)(*s - '0') < 10) {
        if (++n > limit) return 0;
        v = v * 10 + (u64)(*s++ - '0');
    }
    if (n) c->s = s, *value = v;
    return n;
}

static void u_blank(Cursor *c) {
    if (c->s < c->end && *c->s == ' ') c->s++;
}

static bool u_word(Cursor *c, const char *word) {
    size_t n = str_len(word);
    if ((size_t)(c->end - c->s) < n || !mem_eq(c->s, word, n)) return false;
    c->s += n;
    return true;
}

static bool u_number(Cursor *c, Rat *out) {
    Cursor t = *c;
    u64 whole, a, b;
    int digits = u_digits(&t, 7, &whole);
    if (!digits) return false;
    if (t.s < t.end && *t.s == '.') {
        t.s++;
        int k = u_digits(&t, 5, &a);
        if (!k) return false;
        u64 scale = 1;
        for (int i = 0; i < k; i++) scale *= 10;
        q_set(out, (i64)(whole * scale + a), (i64)scale);
    } else if (t.s < t.end && *t.s == '/') {
        t.s++;
        if (digits > 5 || !u_digits(&t, 5, &b) || !(0 < whole && whole < b)) return false;
        q_set(out, (i64)whole, (i64)b);
    } else {
        Cursor mixed = t;
        if (mixed.s < mixed.end && *mixed.s == ' ' && (mixed.s++, u_digits(&mixed, 5, &a)) &&
            mixed.s < mixed.end && *mixed.s == '/') {
            mixed.s++;
            if (!u_digits(&mixed, 5, &b) || !(0 < a && a < b)) return false;
            q_set(out, (i64)(whole * b + a), (i64)b);
            t = mixed;
        } else q_set(out, (i64)whole, 1);
    }
    /* Each digit run must be maximal. */
    if (t.s < t.end && (unsigned)(*t.s - '0') < 10) return false;
    *c = t;
    return true;
}

/* Trim, upper-case and collapse white space. At most 100 ASCII characters. */
static bool u_clean(const char *text, size_t len, char *out, size_t *out_len) {
    size_t n = 0;
    bool gap = false;
    for (size_t i = 0; i < len; i++) {
        u8 ch = (u8)text[i];
        if (ch >= 128) return false;
        if (ch == ' ' || (ch >= 9 && ch <= 13) || (ch >= 28 && ch <= 31)) {
            gap = n > 0;
            continue;
        }
        if (gap) out[n++] = ' ', gap = false;
        if (n >= 100) return false;
        out[n++] = (char)(ch >= 'a' && ch <= 'z' ? ch - 32 : ch);
    }
    *out_len = n;
    return true;
}

static bool parse_dimension(const char *text, size_t len, Rat *out) {
    char buf[104];
    size_t n;
    if (!u_clean(text, len, buf, &n)) return false;
    Cursor c = {buf, buf + n}, t = c;
    Rat value, twelve;
    u64 feet;
    q_set(&twelve, 12, 1);
    bool ok = false;
    if (u_digits(&t, 7, &feet) && (u_blank(&t), u_word(&t, "'") || u_word(&t, "FT"))) {
        Rat tail, ft;
        q_set(&tail, 0, 1);
        if (t.s < t.end) {
            u_blank(&t);
            if (u_word(&t, "-")) u_blank(&t);
            if (!u_number(&t, &tail)) return false;
            u_blank(&t);
            if (!(u_word(&t, "\"") || u_word(&t, "IN")) || t.s != t.end) return false;
            if (q_cmp(&tail, &twelve) >= 0) return false;
        }
        q_set(&ft, (i64)feet, 1);
        q_mul(&value, &ft, &twelve);
        q_add(&value, &value, &tail);
        ok = true;
    } else {
        t = c;
        if (!u_number(&t, &value)) return false;
        u_blank(&t);
        if ((u_word(&t, "\"") || u_word(&t, "IN")) && t.s == t.end) ok = true;
        else {
            Rat factor;
            if (u_word(&t, "MM")) q_set(&factor, 5, 127);
            else if (u_word(&t, "CM")) q_set(&factor, 50, 127);
            else if (u_word(&t, "M")) q_set(&factor, 5000, 127);
            else return false;
            if (t.s != t.end) return false;
            q_mul(&value, &value, &factor);
            ok = true;
        }
    }
    if (!ok || q_sign(&value) <= 0) return false;
    *out = value;
    return true;
}

static bool parse_scale(const char *text, size_t len, Rat *out) {
    char buf[104];
    size_t n;
    if (!u_clean(text, len, buf, &n)) return false;
    Cursor c = {buf, buf + n};
    if (u_word(&c, "SCALE")) {
        u_blank(&c);
        if (u_word(&c, ":")) u_blank(&c);
    }
    Cursor t = c;
    u64 a, b;
    if (u_digits(&t, 6, &a) && (u_blank(&t), u_word(&t, ":")) && (u_blank(&t), u_digits(&t, 6, &b)) &&
        t.s == t.end && a && b) {
        q_set(out, (i64)b, (i64)a);
        return true;
    }
    const char *equals = NULL;
    for (const char *s = c.s; s < c.end; s++)
        if (*s == '=') {
            if (equals) return false;
            equals = s;
        }
    Rat paper, model;
    if (!equals || !parse_dimension(c.s, (size_t)(equals - c.s), &paper) ||
        !parse_dimension(equals + 1, (size_t)(c.end - equals - 1), &model))
        return false;
    q_div(out, &model, &paper);
    return true;
}
