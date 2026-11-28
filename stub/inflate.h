/* Minimal raw-DEFLATE (RFC 1951) decoder. No CRT, no allocation. */
#ifndef PYX_INFLATE_H
#define PYX_INFLATE_H

typedef unsigned char  u8;
typedef unsigned short u16;
typedef unsigned int   u32;
typedef unsigned long long u64;

/* Returns number of bytes written to dst, or -1 on corrupt / truncated data. */
long long pyx_inflate(const u8 *src, u32 srclen, u8 *dst, u32 dstlen);

#endif
