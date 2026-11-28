/* Test harness: extracts a pyx2exe payload on Linux using the same inflate.c
 * as the Windows launcher, so the JS builder + C decoder can be verified. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include "../stub/inflate.h"
#include "../stub/payload.h"

static void mkparents(char *p) {
    for (char *s = p + 1; *s; s++) if (*s == '/') { *s = 0; mkdir(p, 0755); *s = '/'; }
}
int main(int argc, char **argv) {
    if (argc != 3) { fprintf(stderr, "usage: %s app.exe outdir\n", argv[0]); return 2; }
    FILE *f = fopen(argv[1], "rb");
    fseek(f, 0, SEEK_END); long size = ftell(f);
    unsigned char tr[32];
    fseek(f, size - 32, SEEK_SET); fread(tr, 1, 32, f);
    if (memcmp(tr, PYX_MAGIC, 8)) { fprintf(stderr, "bad magic\n"); return 1; }
    unsigned long long off; unsigned int count;
    memcpy(&off, tr + 8, 8); memcpy(&count, tr + 16, 4);
    printf("payload @%llu, %u entries, id=", off, count);
    for (int i = 0; i < 8; i++) printf("%02x", tr[24 + i]);
    printf("\n");
    fseek(f, (long)off, SEEK_SET);
    for (unsigned i = 0; i < count; i++) {
        unsigned char h[11]; fread(h, 1, 11, f);
        unsigned plen = h[1] | h[2] << 8, cs, us; memcpy(&cs, h + 3, 4); memcpy(&us, h + 7, 4);
        char name[70000]; fread(name, 1, plen, f); name[plen] = 0;
        unsigned char *c = malloc(cs ? cs : 1); fread(c, 1, cs, f);
        unsigned char *u = c;
        if (h[0] == 8) {
            u = malloc(us ? us : 1);
            long long n = pyx_inflate(c, cs, u, us);
            if (n != us) { fprintf(stderr, "inflate failed for %s (%lld vs %u)\n", name, n, us); return 1; }
        }
        char path[80000]; snprintf(path, sizeof path, "%s/%s", argv[2], name);
        mkparents(path);
        FILE *o = fopen(path, "wb"); fwrite(u, 1, h[0] == 8 ? us : cs, o); fclose(o);
    }
    long pos = ftell(f);
    if (pos != size - 32) { fprintf(stderr, "trailing mismatch %ld vs %ld\n", pos, size - 32); return 1; }
    printf("ok\n");
    return 0;
}
