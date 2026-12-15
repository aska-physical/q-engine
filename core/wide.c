/* wide.c: exact integers and rationals.
 *
 * Model lengths, areas and scales never touch floating point. A Wide holds
 * up to 1280 bits in sign-magnitude form. The reference bounds every lattice
 * denominator at 512 bits, so a product of two lattice coordinates fits.
 * Anything larger sets a sticky overflow flag and the sheet is refused. */

enum { WIDE_LIMBS = 40 };

typedef struct {
    i32 n;    /* used limbs, zero for the value zero */
    bool neg; /* never set for zero */
    u32 d[WIDE_LIMBS];
} Wide;

static bool wide_overflow;

static void w_trim(Wide *r) {
    while (r->n > 0 && !r->d[r->n - 1]) r->n--;
    if (!r->n) r->neg = false;
}

static void w_set_u64(Wide *r, u64 v) {
    r->neg = false;
    r->d[0] = (u32)v;
    r->d[1] = (u32)(v >> 32);
    r->n = 2;
    w_trim(r);
}

static void w_set_i64(Wide *r, i64 v) {
    w_set_u64(r, v < 0 ? (u64)0 - (u64)v : (u64)v);
    if (v < 0) r->neg = true;
}

static inline bool w_zero(const Wide *a) { return a->n == 0; }

static bool w_fits_u64(const Wide *a) { return a->n <= 2; }

static u64 w_low_u64(const Wide *a) {
    return (a->n > 0 ? a->d[0] : 0) | (u64)(a->n > 1 ? a->d[1] : 0) << 32;
}

static int w_bits(const Wide *a) {
    if (!a->n) return 0;
    return 32 * a->n - __builtin_clz(a->d[a->n - 1]);
}

static int w_cmp_mag(const Wide *a, const Wide *b) {
    if (a->n != b->n) return a->n < b->n ? -1 : 1;
    for (int i = a->n - 1; i >= 0; i--)
        if (a->d[i] != b->d[i]) return a->d[i] < b->d[i] ? -1 : 1;
    return 0;
}

static int w_cmp(const Wide *a, const Wide *b) {
    if (a->neg != b->neg) return a->neg ? -1 : 1;
    int c = w_cmp_mag(a, b);
    return a->neg ? -c : c;
}

static bool w_eq(const Wide *a, const Wide *b) { return w_cmp(a, b) == 0; }

static void w_fail(Wide *r) {
    wide_overflow = true;
    r->n = 0;
    r->neg = false;
}

/* r = |a| + |b|, sign left to the caller. r may alias either operand. */
static void w_add_mag(Wide *r, const Wide *a, const Wide *b) {
    if (a->n < b->n) {
        const Wide *t = a;
        a = b;
        b = t;
    }
    u64 carry = 0;
    int n = a->n, i = 0;
    for (; i < b->n; i++) {
        carry += (u64)a->d[i] + b->d[i];
        r->d[i] = (u32)carry;
        carry >>= 32;
    }
    for (; i < n; i++) {
        carry += a->d[i];
        r->d[i] = (u32)carry;
        carry >>= 32;
    }
    if (carry) {
        if (n == WIDE_LIMBS) {
            w_fail(r);
            return;
        }
        r->d[n++] = (u32)carry;
    }
    r->n = n;
}

/* r = |a| - |b| for |a| >= |b|. */
static void w_sub_mag(Wide *r, const Wide *a, const Wide *b) {
    i64 borrow = 0;
    int i = 0, n = a->n;
    for (; i < b->n; i++) {
        i64 t = (i64)a->d[i] - b->d[i] + borrow;
        r->d[i] = (u32)t;
        borrow = t >> 32;
    }
    for (; i < n; i++) {
        i64 t = (i64)a->d[i] + borrow;
        r->d[i] = (u32)t;
        borrow = t >> 32;
    }
    r->n = n;
    w_trim(r);
}

static void w_addsub(Wide *r, const Wide *a, const Wide *b, bool negate_b) {
    bool bneg = b->n ? b->neg != negate_b : false;
    bool aneg = a->neg;
    if (aneg == bneg) {
        w_add_mag(r, a, b);
        r->neg = r->n ? aneg : false;
    } else {
        int c = w_cmp_mag(a, b);
        if (c == 0) {
            r->n = 0;
            r->neg = false;
        } else if (c > 0) {
            w_sub_mag(r, a, b);
            r->neg = aneg;
        } else {
            w_sub_mag(r, b, a);
            r->neg = bneg;
        }
    }
}

static void w_add(Wide *r, const Wide *a, const Wide *b) { w_addsub(r, a, b, false); }
static void w_sub(Wide *r, const Wide *a, const Wide *b) { w_addsub(r, a, b, true); }

static void w_mul(Wide *r, const Wide *a, const Wide *b) {
    if (!a->n || !b->n) {
        r->n = 0;
        r->neg = false;
        return;
    }
    if (a->n + b->n > WIDE_LIMBS + 1) {
        w_fail(r);
        return;
    }
    u32 out[WIDE_LIMBS + 1] = {0};
    for (int i = 0; i < a->n; i++) {
        u64 carry = 0, x = a->d[i];
        for (int j = 0; j < b->n; j++) {
            carry += x * b->d[j] + out[i + j];
            out[i + j] = (u32)carry;
            carry >>= 32;
        }
        out[i + b->n] = (u32)carry;
    }
    int n = a->n + b->n;
    if (!out[n - 1]) n--;
    if (n > WIDE_LIMBS) {
        w_fail(r);
        return;
    }
    bool neg = a->neg != b->neg;
    memcpy(r->d, out, (size_t)n * sizeof(u32));
    r->n = n;
    r->neg = neg;
}

static void w_mul_u64(Wide *r, const Wide *a, u64 m) {
    Wide t;
    w_set_u64(&t, m);
    w_mul(r, a, &t);
}

static void w_shl(Wide *r, const Wide *a, int bits) {
    if (!a->n) {
        *r = *a;
        return;
    }
    int limbs = bits / 32, rem = bits % 32;
    if (a->n + limbs + 1 > WIDE_LIMBS) {
        w_fail(r);
        return;
    }
    Wide t = {.neg = a->neg};
    for (int i = 0; i < limbs; i++) t.d[i] = 0;
    u32 carry = 0;
    for (int i = 0; i < a->n; i++) {
        u64 v = (u64)a->d[i] << rem | carry;
        t.d[i + limbs] = (u32)v;
        carry = (u32)(v >> 32);
    }
    t.d[a->n + limbs] = carry;
    t.n = a->n + limbs + 1;
    w_trim(&t);
    *r = t;
}

/* Magnitude division by a single limb. Returns the remainder. */
static u32 w_divmod_u32(Wide *q, const Wide *a, u32 m) {
    u64 rem = 0;
    Wide t = {.neg = a->neg, .n = a->n};
    for (int i = a->n - 1; i >= 0; i--) {
        u64 cur = rem << 32 | a->d[i];
        t.d[i] = (u32)(cur / m);
        rem = cur % m;
    }
    w_trim(&t);
    *q = t;
    return (u32)rem;
}

/* Truncating magnitude division, Knuth's algorithm D. Signs are ignored and
 * both results are nonnegative. b must be nonzero. q and rem may be NULL. */
static void w_divmod(Wide *q, Wide *rem, const Wide *a, const Wide *b) {
    Wide quot = {0}, rest = {0};
    if (w_cmp_mag(a, b) < 0) {
        rest = *a;
        rest.neg = false;
    } else if (b->n == 1) {
        u32 r = w_divmod_u32(&quot, a, b->d[0]);
        quot.neg = false;
        w_set_u64(&rest, r);
    } else {
        int n = b->n, m = a->n - n, s = __builtin_clz(b->d[n - 1]);
        u32 v[WIDE_LIMBS], u[WIDE_LIMBS + 1];
        for (int i = n - 1; i > 0; i--)
            v[i] = s ? b->d[i] << s | b->d[i - 1] >> (32 - s) : b->d[i];
        v[0] = b->d[0] << s;
        u[a->n] = s ? a->d[a->n - 1] >> (32 - s) : 0;
        for (int i = a->n - 1; i > 0; i--)
            u[i] = s ? a->d[i] << s | a->d[i - 1] >> (32 - s) : a->d[i];
        u[0] = a->d[0] << s;
        for (int j = m; j >= 0; j--) {
            u64 num = (u64)u[j + n] << 32 | u[j + n - 1];
            u64 qhat = num / v[n - 1], rhat = num % v[n - 1];
            while (qhat >> 32 || qhat * v[n - 2] > (rhat << 32 | u[j + n - 2])) {
                qhat--;
                rhat += v[n - 1];
                if (rhat >> 32) break;
            }
            i64 borrow = 0;
            u64 carry = 0;
            for (int i = 0; i < n; i++) {
                u64 p = qhat * v[i] + carry;
                carry = p >> 32;
                i64 t = (i64)u[i + j] - (i64)(u32)p + borrow;
                u[i + j] = (u32)t;
                borrow = t >> 32;
            }
            i64 t = (i64)u[j + n] - (i64)carry + borrow;
            u[j + n] = (u32)t;
            if (t < 0) {
                qhat--;
                u64 c = 0;
                for (int i = 0; i < n; i++) {
                    c += (u64)u[i + j] + v[i];
                    u[i + j] = (u32)c;
                    c >>= 32;
                }
                u[j + n] += (u32)c;
            }
            quot.d[j] = (u32)qhat;
        }
        quot.n = m + 1;
        w_trim(&quot);
        for (int i = 0; i < n; i++)
            rest.d[i] = s ? u[i] >> s | (u64)u[i + 1] << (32 - s) : u[i];
        rest.n = n;
        w_trim(&rest);
    }
    if (q) *q = quot;
    if (rem) *rem = rest;
}

static u64 gcd_u64(u64 a, u64 b) {
    while (b) {
        u64 t = a % b;
        a = b;
        b = t;
    }
    return a;
}

static void w_gcd(Wide *r, const Wide *a, const Wide *b) {
    Wide x = *a, y = *b;
    x.neg = y.neg = false;
    while (!w_zero(&y)) {
        if (w_fits_u64(&x) && w_fits_u64(&y)) {
            w_set_u64(&x, gcd_u64(w_low_u64(&x), w_low_u64(&y)));
            break;
        }
        Wide t;
        w_divmod(NULL, &t, &x, &y);
        x = y;
        y = t;
    }
    *r = x;
}

/* Least common multiple of positive values. */
static void w_lcm(Wide *r, const Wide *a, const Wide *b) {
    Wide g, t;
    w_gcd(&g, a, b);
    w_divmod(&t, NULL, a, &g);
    w_mul(r, &t, b);
    r->neg = false;
}

static void buf_wide(Buf *b, const Wide *a) {
    if (!a->n) {
        buf_putc(b, '0');
        return;
    }
    u32 chunks[WIDE_LIMBS * 32 / 29 + 2];
    int count = 0;
    Wide t = *a;
    while (t.n) chunks[count++] = w_divmod_u32(&t, &t, 1000000000u);
    if (a->neg) buf_putc(b, '-');
    buf_u64(b, chunks[--count]);
    while (count) {
        u32 c = chunks[--count];
        char tmp[9];
        for (int i = 8; i >= 0; i--) {
            tmp[i] = (char)('0' + c % 10);
            c /= 10;
        }
        buf_put(b, tmp, 9);
    }
}

/* ---- Rationals ----------------------------------------------------------- */

typedef struct {
    Wide num, den; /* den > 0 and gcd(|num|, den) = 1 */
} Rat;

static void q_norm(Rat *r) {
    if (w_zero(&r->den)) {
        wide_overflow = true;
        w_set_u64(&r->den, 1);
        r->num.n = 0;
        r->num.neg = false;
        return;
    }
    if (r->den.neg) {
        r->den.neg = false;
        if (r->num.n) r->num.neg = !r->num.neg;
    }
    if (r->den.n == 1 && r->den.d[0] == 1) return;
    Wide g;
    w_gcd(&g, &r->num, &r->den);
    if (g.n == 1 && g.d[0] == 1) return;
    bool neg = r->num.neg;
    w_divmod(&r->num, NULL, &r->num, &g);
    r->num.neg = r->num.n ? neg : false;
    w_divmod(&r->den, NULL, &r->den, &g);
}

static void q_set(Rat *r, i64 num, i64 den) {
    w_set_i64(&r->num, num);
    w_set_i64(&r->den, den);
    q_norm(r);
}

static void q_add(Rat *r, const Rat *a, const Rat *b) {
    Rat t;
    Wide x, y;
    w_mul(&x, &a->num, &b->den);
    w_mul(&y, &b->num, &a->den);
    w_add(&t.num, &x, &y);
    w_mul(&t.den, &a->den, &b->den);
    q_norm(&t);
    *r = t;
}

static void q_sub(Rat *r, const Rat *a, const Rat *b) {
    Rat n = *b;
    if (n.num.n) n.num.neg = !n.num.neg;
    q_add(r, a, &n);
}

static void q_mul(Rat *r, const Rat *a, const Rat *b) {
    Rat t;
    w_mul(&t.num, &a->num, &b->num);
    w_mul(&t.den, &a->den, &b->den);
    q_norm(&t);
    *r = t;
}

static void q_div(Rat *r, const Rat *a, const Rat *b) {
    Rat t;
    w_mul(&t.num, &a->num, &b->den);
    w_mul(&t.den, &a->den, &b->num);
    q_norm(&t);
    *r = t;
}

static int q_cmp(const Rat *a, const Rat *b) {
    Wide x, y;
    w_mul(&x, &a->num, &b->den);
    w_mul(&y, &b->num, &a->den);
    return w_cmp(&x, &y);
}

static bool q_eq(const Rat *a, const Rat *b) {
    return w_eq(&a->num, &b->num) && w_eq(&a->den, &b->den);
}

static int q_sign(const Rat *a) { return a->num.n ? (a->num.neg ? -1 : 1) : 0; }

static bool q_integral(const Rat *a) { return a->den.n == 1 && a->den.d[0] == 1; }

/* Python str(Fraction): "p" for integers, otherwise "p/q". */
static void buf_rat(Buf *b, const Rat *a) {
    buf_wide(b, &a->num);
    if (!q_integral(a)) {
        buf_putc(b, '/');
        buf_wide(b, &a->den);
    }
}

/* ---- Decimal conversion of doubles ---------------------------------------- */

static void w_pow10(Wide *r, int k) {
    w_set_u64(r, 1);
    while (k >= 18) {
        w_mul_u64(r, r, 1000000000000000000u);
        k -= 18;
    }
    u64 p = 1;
    while (k-- > 0) p *= 10;
    w_mul_u64(r, r, p);
}

/* Seventeen significant digits, correctly rounded, always round trip. */
static void buf_f64(Buf *b, double v) {
    union { double f; u64 i; } u = {v};
    if (!f_finite(v)) {
        buf_puts(b, "null");
        return;
    }
    if (u.i >> 63) buf_putc(b, '-');
    if (v == 0) {
        buf_puts(b, "0.0");
        return;
    }
    int e = (int)(u.i >> 52 & 0x7ff);
    u64 m = u.i & (((u64)1 << 52) - 1);
    if (e) m |= (u64)1 << 52;
    else e = 1;
    e -= 1075;
    int msb = 63 - __builtin_clzll(m) + e;
    int k = msb >= 0 ? (msb * 1233) >> 12 : -(((-msb) * 1233 >> 12) + 1);
    bool saved = wide_overflow;
    u64 digits = 0;
    for (int attempt = 0; attempt < 3; attempt++) {
        Wide num, den, q, r, twice;
        w_set_u64(&num, m);
        w_set_u64(&den, 1);
        int p = 16 - k;
        Wide ten;
        w_pow10(&ten, p < 0 ? -p : p);
        if (p >= 0) w_mul(&num, &num, &ten);
        else w_mul(&den, &den, &ten);
        if (e >= 0) w_shl(&num, &num, e);
        else w_shl(&den, &den, -e);
        w_divmod(&q, &r, &num, &den);
        w_shl(&twice, &r, 1);
        int c = w_cmp_mag(&twice, &den);
        digits = w_low_u64(&q);
        if (c > 0 || (c == 0 && (digits & 1))) digits++;
        if (digits >= 100000000000000000u) k++;
        else if (digits < 10000000000000000u) k--;
        else break;
    }
    wide_overflow = saved;
    char s[17];
    for (int i = 16; i >= 0; i--) {
        s[i] = (char)('0' + digits % 10);
        digits /= 10;
    }
    int n = 17;
    while (n > 1 && s[n - 1] == '0') n--;
    if (k >= 0 && k < 17) {
        int whole = k + 1;
        for (int i = 0; i < whole; i++) buf_putc(b, i < n ? s[i] : '0');
        buf_putc(b, '.');
        if (n > whole) buf_put(b, s + whole, (size_t)(n - whole));
        else buf_putc(b, '0');
    } else if (k < 0 && k >= -6) {
        buf_puts(b, "0.");
        for (int i = -1; i > k; i--) buf_putc(b, '0');
        buf_put(b, s, (size_t)n);
    } else {
        buf_putc(b, s[0]);
        buf_putc(b, '.');
        if (n > 1) buf_put(b, s + 1, (size_t)(n - 1));
        else buf_putc(b, '0');
        buf_putc(b, 'e');
        buf_i64(b, k);
    }
}

/* Correctly rounded num / 10^frac for decimal text. Requires num < 2^64. */
static double f_decimal(u64 mant, int frac, bool exact_mant) {
    static const double pow10[] = {1e0,  1e1,  1e2,  1e3,  1e4,  1e5,  1e6,  1e7,
                                   1e8,  1e9,  1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
                                   1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22};
    if (exact_mant && mant < ((u64)1 << 53) && frac <= 22) return (double)mant / pow10[frac];
    if (!mant) return 0;
    Wide num, den, q, r;
    bool saved = wide_overflow;
    w_set_u64(&num, mant);
    w_pow10(&den, frac);
    int shift = 56 - (w_bits(&num) - w_bits(&den));
    if (shift >= 0) w_shl(&num, &num, shift);
    else w_shl(&den, &den, -shift);
    w_divmod(&q, &r, &num, &den);
    u64 v = w_low_u64(&q);
    int extra = 64 - __builtin_clzll(v) - 53;
    u64 low = v & (((u64)1 << extra) - 1), half = (u64)1 << (extra - 1);
    v >>= extra;
    if (low > half || (low == half && (!w_zero(&r) || !exact_mant || (v & 1)))) v++;
    wide_overflow = saved;
    double result = (double)v;
    int e = extra - shift;
    while (e > 0) result *= 2, e--;
    while (e < 0) result *= 0.5, e++;
    return result;
}
