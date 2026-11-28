/* Minimal raw-DEFLATE decoder (canonical-Huffman, puff-style).
 * Written for the pyx2exe launcher: freestanding, no CRT, no heap.
 */
#include "inflate.h"

#define MAXBITS 15
#define MAXLCODES 286
#define MAXDCODES 30
#define FIXLCODES 288

typedef struct {
    const u8 *in, *inend;
    u8 *out, *outstart, *outend;
    u32 bitbuf;
    int bitcnt;
    int err;
} state;

typedef struct {
    short count[MAXBITS + 1];
    short symbol[FIXLCODES];
} huff;

static int bits(state *s, int need) {
    u32 val = s->bitbuf;
    while (s->bitcnt < need) {
        if (s->in >= s->inend) { s->err = 1; return 0; }
        val |= (u32)(*s->in++) << s->bitcnt;
        s->bitcnt += 8;
    }
    s->bitbuf = (u32)(val >> need);
    s->bitcnt -= need;
    return (int)(val & ((1UL << need) - 1));
}

static int stored(state *s) {
    u32 len, nlen;
    s->bitbuf = 0; s->bitcnt = 0;           /* discard leftover bits */
    if (s->in + 4 > s->inend) return -1;
    len  = s->in[0] | (s->in[1] << 8);
    nlen = s->in[2] | (s->in[3] << 8);
    s->in += 4;
    if (len != (~nlen & 0xffff)) return -1;
    if (s->in + len > s->inend) return -1;
    if (s->out + len > s->outend) return -1;
    while (len--) *s->out++ = *s->in++;
    return 0;
}

static int decode(state *s, const huff *h) {
    int code = 0, first = 0, index = 0, len, count;
    for (len = 1; len <= MAXBITS; len++) {
        code |= bits(s, 1);
        if (s->err) return -1;
        count = h->count[len];
        if (code - count < first) return h->symbol[index + (code - first)];
        index += count;
        first += count;
        first <<= 1;
        code <<= 1;
    }
    return -1;
}

/* returns 0 ok, <0 over-subscribed, >0 incomplete (allowed for single codes) */
static int construct(huff *h, const short *length, int n) {
    int symbol, len, left;
    short offs[MAXBITS + 1];
    for (len = 0; len <= MAXBITS; len++) h->count[len] = 0;
    for (symbol = 0; symbol < n; symbol++) h->count[length[symbol]]++;
    if (h->count[0] == n) return 0;
    left = 1;
    for (len = 1; len <= MAXBITS; len++) {
        left <<= 1;
        left -= h->count[len];
        if (left < 0) return left;
    }
    offs[1] = 0;
    for (len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len] + h->count[len];
    for (symbol = 0; symbol < n; symbol++)
        if (length[symbol] != 0) h->symbol[offs[length[symbol]]++] = (short)symbol;
    return left;
}

static const short lbase[29] = {3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,
    35,43,51,59,67,83,99,115,131,163,195,227,258};
static const short lext[29] = {0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,
    3,3,3,3,4,4,4,4,5,5,5,5,0};
static const short dbase[30] = {1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,
    257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577};
static const short dext[30] = {0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,
    7,7,8,8,9,9,10,10,11,11,12,12,13,13};

static int codes(state *s, const huff *lencode, const huff *distcode) {
    int symbol, len;
    u32 dist;
    for (;;) {
        symbol = decode(s, lencode);
        if (symbol < 0) return -1;
        if (symbol < 256) {
            if (s->out >= s->outend) return -1;
            *s->out++ = (u8)symbol;
        } else if (symbol == 256) {
            return 0;
        } else {
            symbol -= 257;
            if (symbol >= 29) return -1;
            len = lbase[symbol] + bits(s, lext[symbol]);
            symbol = decode(s, distcode);
            if (symbol < 0 || symbol >= 30) return -1;
            dist = (u32)(dbase[symbol] + bits(s, dext[symbol]));
            if (s->err) return -1;
            if (dist > (u32)(s->out - s->outstart)) return -1;
            if (s->out + len > s->outend) return -1;
            {
                const u8 *from = s->out - dist;
                while (len--) *s->out++ = *from++;
            }
        }
    }
}

static int fixed(state *s) {
    static int built = 0;
    static huff lencode, distcode;
    if (!built) {
        short lengths[FIXLCODES];
        int symbol;
        for (symbol = 0; symbol < 144; symbol++) lengths[symbol] = 8;
        for (; symbol < 256; symbol++) lengths[symbol] = 9;
        for (; symbol < 280; symbol++) lengths[symbol] = 7;
        for (; symbol < FIXLCODES; symbol++) lengths[symbol] = 8;
        construct(&lencode, lengths, FIXLCODES);
        for (symbol = 0; symbol < MAXDCODES; symbol++) lengths[symbol] = 5;
        construct(&distcode, lengths, MAXDCODES);
        built = 1;
    }
    return codes(s, &lencode, &distcode);
}

static int dynamic(state *s) {
    static const short order[19] = {16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15};
    int nlen, ndist, ncode, index, err;
    short lengths[MAXLCODES + MAXDCODES];
    huff lencode, distcode;

    nlen = bits(s, 5) + 257;
    ndist = bits(s, 5) + 1;
    ncode = bits(s, 4) + 4;
    if (s->err) return -1;
    if (nlen > MAXLCODES || ndist > MAXDCODES) return -1;

    for (index = 0; index < ncode; index++) lengths[order[index]] = (short)bits(s, 3);
    for (; index < 19; index++) lengths[order[index]] = 0;
    if (s->err) return -1;
    if (construct(&lencode, lengths, 19) != 0) return -1;

    index = 0;
    while (index < nlen + ndist) {
        int symbol = decode(s, &lencode);
        if (symbol < 0) return -1;
        if (symbol < 16) {
            lengths[index++] = (short)symbol;
        } else {
            int len = 0, rep;
            if (symbol == 16) {
                if (index == 0) return -1;
                len = lengths[index - 1];
                rep = 3 + bits(s, 2);
            } else if (symbol == 17) {
                rep = 3 + bits(s, 3);
            } else {
                rep = 11 + bits(s, 7);
            }
            if (s->err) return -1;
            if (index + rep > nlen + ndist) return -1;
            while (rep--) lengths[index++] = (short)len;
        }
    }
    if (lengths[256] == 0) return -1;

    err = construct(&lencode, lengths, nlen);
    if (err < 0 || (err > 0 && nlen - lencode.count[0] != 1)) return -1;
    err = construct(&distcode, lengths + nlen, ndist);
    if (err < 0 || (err > 0 && ndist - distcode.count[0] != 1)) return -1;

    return codes(s, &lencode, &distcode);
}

long long pyx_inflate(const u8 *src, u32 srclen, u8 *dst, u32 dstlen) {
    state s;
    int last, type, err;
    s.in = src; s.inend = src + srclen;
    s.out = dst; s.outstart = dst; s.outend = dst + dstlen;
    s.bitbuf = 0; s.bitcnt = 0; s.err = 0;
    do {
        last = bits(&s, 1);
        type = bits(&s, 2);
        if (s.err) return -1;
        if (type == 0) err = stored(&s);
        else if (type == 1) err = fixed(&s);
        else if (type == 2) err = dynamic(&s);
        else err = -1;
        if (err != 0 || s.err) return -1;
    } while (!last);
    return (long long)(s.out - s.outstart);
}
