/* pyx2exe payload format (appended to the launcher stub, all little-endian)
 *
 *   [stub exe bytes]
 *   entry * count:
 *       u8  method      0 = stored, 8 = raw deflate
 *       u16 path_len
 *       u32 csize       bytes of data that follow
 *       u32 usize       size after decompression
 *       u8  path[path_len]   UTF-8, '/' separated, relative
 *       u8  data[csize]
 *   trailer (32 bytes):
 *       u8  magic[8]    "PYX2EXE\x01"
 *       u64 payload_offset   file offset of the first entry
 *       u32 count
 *       u32 flags       reserved (0)
 *       u8  build_id[8] random per build; names the cache folder
 *
 * Special entry ".pyx/entry" holds the script path to run, relative to the
 * extraction root (e.g. "app/main.py").
 */
#ifndef PYX_PAYLOAD_H
#define PYX_PAYLOAD_H

#define PYX_MAGIC "PYX2EXE\x01"
#define PYX_TRAILER_SIZE 32
#define PYX_ENTRY_HEADER 11

#endif
