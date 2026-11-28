/* pyx2exe launcher stub for Windows x64.
 *
 * Built without the C runtime (see build.sh). At start it:
 *   1. reads the payload appended to its own .exe (see payload.h),
 *   2. extracts it once to %LOCALAPPDATA%\pyx2exe\<build_id>\,
 *   3. runs  <root>\python.exe  (or pythonw.exe for the windowed build)
 *      on the entry script, forwarding command-line arguments,
 *   4. exits with the script's exit code.
 *
 * Compile with -DPYX_WINDOWED for the GUI (no console) variant.
 */
#include "inflate.h"
#include "payload.h"

typedef void *HANDLE;
typedef unsigned long DWORD;   /* 32-bit on Windows (LLP64) */
typedef int BOOL;
typedef unsigned long long SIZE_T;
typedef unsigned short WORD;
typedef unsigned short WCHAR;   /* wchar_t is 16-bit on Windows */

typedef struct {
    DWORD cb; WCHAR *lpReserved; WCHAR *lpDesktop; WCHAR *lpTitle;
    DWORD dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars;
    DWORD dwFillAttribute, dwFlags;
    WORD wShowWindow, cbReserved2;
    u8 *lpReserved2;
    HANDLE hStdInput, hStdOutput, hStdError;
} STARTUPINFOW;

typedef struct { HANDLE hProcess, hThread; DWORD dwProcessId, dwThreadId; } PROCESS_INFORMATION;

#define IMP __declspec(dllimport)
IMP DWORD  GetModuleFileNameW(HANDLE, WCHAR *, DWORD);
IMP HANDLE CreateFileW(const WCHAR *, DWORD, DWORD, void *, DWORD, DWORD, HANDLE);
IMP BOOL   ReadFile(HANDLE, void *, DWORD, DWORD *, void *);
IMP BOOL   WriteFile(HANDLE, const void *, DWORD, DWORD *, void *);
IMP BOOL   SetFilePointerEx(HANDLE, long long, long long *, DWORD);
IMP BOOL   GetFileSizeEx(HANDLE, long long *);
IMP BOOL   CloseHandle(HANDLE);
IMP BOOL   CreateDirectoryW(const WCHAR *, void *);
IMP DWORD  GetFileAttributesW(const WCHAR *);
IMP DWORD  GetEnvironmentVariableW(const WCHAR *, WCHAR *, DWORD);
IMP BOOL   SetEnvironmentVariableW(const WCHAR *, const WCHAR *);
IMP WCHAR *GetCommandLineW(void);
IMP BOOL   CreateProcessW(const WCHAR *, WCHAR *, void *, void *, BOOL, DWORD, void *,
                          const WCHAR *, STARTUPINFOW *, PROCESS_INFORMATION *);
IMP DWORD  WaitForSingleObject(HANDLE, DWORD);
IMP BOOL   GetExitCodeProcess(HANDLE, DWORD *);
IMP void   ExitProcess(unsigned int);
IMP HANDLE GetProcessHeap(void);
IMP void  *HeapAlloc(HANDLE, DWORD, SIZE_T);
IMP BOOL   HeapFree(HANDLE, DWORD, void *);
IMP int    MultiByteToWideChar(unsigned int, DWORD, const char *, int, WCHAR *, int);
IMP BOOL   SetConsoleCtrlHandler(void *, BOOL);
IMP DWORD  GetLastError(void);
IMP int    MessageBoxW(HANDLE, const WCHAR *, const WCHAR *, unsigned int);

#define GENERIC_READ  0x80000000UL
#define GENERIC_WRITE 0x40000000UL
#define SHARE_ALL     7UL
#define OPEN_EXISTING 3
#define CREATE_ALWAYS 2
#define ATTR_NORMAL   0x80
#define BAD_HANDLE    ((HANDLE)(long long)-1)
#define BAD_ATTR      0xFFFFFFFFUL
#define CP_UTF8       65001
#define WPATH         32768

/* compiler may emit calls to these even without a CRT */
void *memset(void *d, int c, SIZE_T n) { u8 *p = d; while (n--) *p++ = (u8)c; return d; }
void *memcpy(void *d, const void *s, SIZE_T n) { u8 *p = d; const u8 *q = s; while (n--) *p++ = *q++; return d; }
int _fltused = 0;

static HANDLE heap;
static void *xalloc(SIZE_T n);

static void fail(const WCHAR *what) {
    WCHAR *msg = (WCHAR *)HeapAlloc(GetProcessHeap(), 8, 1024 * sizeof(WCHAR));
    const WCHAR *pre = L"This app could not start.\n\n";
    int i = 0, j;
    DWORD code = GetLastError();
    if (msg) {
        for (j = 0; pre[j]; j++) msg[i++] = pre[j];
        for (j = 0; what[j] && i < 900; j++) msg[i++] = what[j];
        if (code) {
            const WCHAR *ec = L"\n\nWindows error code: ";
            WCHAR digits[12]; int k = 0;
            for (j = 0; ec[j]; j++) msg[i++] = ec[j];
            do { digits[k++] = (WCHAR)(L'0' + code % 10); code /= 10; } while (code);
            while (k) msg[i++] = digits[--k];
        }
        msg[i] = 0;
    }
    MessageBoxW(0, msg ? msg : what, L"pyx2exe launcher", 0x10);
    ExitProcess(1);
}

static void *xalloc(SIZE_T n) {
    void *p = HeapAlloc(heap, 0, n ? n : 1);
    if (!p) fail(L"Out of memory.");
    return p;
}

static int wlen(const WCHAR *s) { int n = 0; while (s[n]) n++; return n; }
static void wcat(WCHAR *d, const WCHAR *s) { int n = wlen(d); while (*s) d[n++] = *s++; d[n] = 0; }
static void wcpy(WCHAR *d, const WCHAR *s) { while ((*d++ = *s++)); }

static void read_exact(HANDLE f, void *buf, DWORD n) {
    u8 *p = buf;
    while (n) {
        DWORD got = 0;
        if (!ReadFile(f, p, n, &got, 0) || got == 0) fail(L"Could not read the app's bundled files.");
        p += got; n -= got;
    }
}

static void write_all(HANDLE f, const u8 *p, u64 n) {
    while (n) {
        DWORD chunk = n > 0x40000000ULL ? 0x40000000UL : (DWORD)n, put = 0;
        if (!WriteFile(f, p, chunk, &put, 0) || put == 0) fail(L"Could not write extracted files (is the disk full?).");
        p += put; n -= put;
    }
}

static u32 le32(const u8 *p) { return p[0] | (p[1] << 8) | (p[2] << 16) | ((u32)p[3] << 24); }
static u64 le64(const u8 *p) { return le32(p) | ((u64)le32(p + 4) << 32); }

/* Create every parent directory of a "\\?\" prefixed path. */
static void make_parents(WCHAR *path) {
    int i;
    for (i = 7; path[i]; i++) {           /* skip \\?\C:\ */
        if (path[i] == L'\\') {
            path[i] = 0;
            CreateDirectoryW(path, 0);
            path[i] = L'\\';
        }
    }
}

/* Append UTF-8 relative path to wide buffer, converting '/' to '\'. */
static void append_rel(WCHAR *dst, const char *utf8, int n) {
    int base = wlen(dst), w, i;
    w = MultiByteToWideChar(CP_UTF8, 0, utf8, n, dst + base, WPATH - base - 1);
    if (w <= 0) fail(L"Bad file name in bundle.");
    dst[base + w] = 0;
    for (i = base; dst[i]; i++) if (dst[i] == L'/') dst[i] = L'\\';
}

static int unsafe_path(const char *p, int n) {
    int i;
    if (n == 0 || p[0] == '/' || p[0] == '\\') return 1;
    for (i = 0; i < n; i++) {
        if (p[i] == ':') return 1;
        if (p[i] == '.' && i + 1 < n && p[i + 1] == '.' &&
            (i == 0 || p[i - 1] == '/') && (i + 2 == n || p[i + 2] == '/')) return 1;
    }
    return 0;
}

static void extract(HANDLE self, u64 offset, u32 count, const WCHAR *root /* \\?\... with trailing \ */) {
    WCHAR *path = xalloc(WPATH * sizeof(WCHAR));
    u8 hdr[PYX_ENTRY_HEADER];
    char *name = xalloc(65536);
    u32 i;

    if (!SetFilePointerEx(self, (long long)offset, 0, 0)) fail(L"Could not seek in the app file.");

    for (i = 0; i < count; i++) {
        u32 csize, usize, plen;
        u8 method, *cdata, *udata;
        HANDLE out;

        read_exact(self, hdr, PYX_ENTRY_HEADER);
        method = hdr[0];
        plen = hdr[1] | (hdr[2] << 8);
        csize = le32(hdr + 3);
        usize = le32(hdr + 7);
        read_exact(self, name, plen);
        if (unsafe_path(name, (int)plen)) fail(L"Unsafe file path in bundle.");

        cdata = xalloc(csize);
        if (csize) read_exact(self, cdata, csize);
        if (method == 8) {
            udata = xalloc(usize);
            if (pyx_inflate(cdata, csize, udata, usize) != (long long)usize)
                fail(L"The app file is damaged (decompression failed). Try downloading it again.");
            HeapFree(heap, 0, cdata);
        } else if (method == 0) {
            udata = cdata;
            usize = csize;
        } else {
            fail(L"Unknown compression method in bundle.");
            return;
        }

        wcpy(path, root);
        append_rel(path, name, (int)plen);
        make_parents(path);
        out = CreateFileW(path, GENERIC_WRITE, 0, 0, CREATE_ALWAYS, ATTR_NORMAL, 0);
        if (out == BAD_HANDLE) {
            /* file locked by another running copy that already extracted it */
            if (GetFileAttributesW(path) == BAD_ATTR) fail(L"Could not create an extracted file.");
        } else {
            write_all(out, udata, usize);
            CloseHandle(out);
        }
        HeapFree(heap, 0, udata);
    }
    HeapFree(heap, 0, name);
    HeapFree(heap, 0, path);
}

static WCHAR *skip_argv0(WCHAR *cmd) {
    if (*cmd == L'"') {
        cmd++;
        while (*cmd && *cmd != L'"') cmd++;
        if (*cmd) cmd++;
    } else {
        while (*cmd && *cmd != L' ' && *cmd != L'\t') cmd++;
    }
    while (*cmd == L' ' || *cmd == L'\t') cmd++;
    return cmd;
}

void entry(void) {
    WCHAR *self_path, *root, *lroot, *tmp, *cmd, *args;
    HANDLE self;
    long long size;
    u8 trailer[PYX_TRAILER_SIZE];
    u64 offset;
    u32 count, i;
    static const char hex[] = "0123456789abcdef";
    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    DWORD code = 1;

    heap = GetProcessHeap();
    self_path = xalloc(WPATH * sizeof(WCHAR));
    root = xalloc(WPATH * sizeof(WCHAR));
    lroot = xalloc(WPATH * sizeof(WCHAR));
    tmp = xalloc(WPATH * sizeof(WCHAR));

    if (!GetModuleFileNameW(0, self_path, WPATH)) fail(L"Could not find the app's own file.");
    self = CreateFileW(self_path, GENERIC_READ, SHARE_ALL, 0, OPEN_EXISTING, ATTR_NORMAL, 0);
    if (self == BAD_HANDLE) fail(L"Could not open the app's own file.");
    if (!GetFileSizeEx(self, &size) || size < PYX_TRAILER_SIZE) fail(L"The app file is too small.");
    if (!SetFilePointerEx(self, size - PYX_TRAILER_SIZE, 0, 0)) fail(L"Could not seek in the app file.");
    read_exact(self, trailer, PYX_TRAILER_SIZE);
    for (i = 0; i < 8; i++)
        if (trailer[i] != (u8)PYX_MAGIC[i]) fail(L"No bundled Python app was found in this file.");
    offset = le64(trailer + 8);
    count = le32(trailer + 16);

    /* root = %LOCALAPPDATA%\pyx2exe\<id>\  (falls back to %TEMP%) */
    if (!GetEnvironmentVariableW(L"LOCALAPPDATA", root, WPATH - 64) &&
        !GetEnvironmentVariableW(L"TEMP", root, WPATH - 64))
        fail(L"Could not find a folder to unpack the app into.");
    if (root[wlen(root) - 1] != L'\\') wcat(root, L"\\");
    wcat(root, L"pyx2exe\\");
    {
        int n = wlen(root);
        for (i = 0; i < 8; i++) {
            root[n++] = (WCHAR)hex[trailer[24 + i] >> 4];
            root[n++] = (WCHAR)hex[trailer[24 + i] & 15];
        }
        root[n++] = L'\\';
        root[n] = 0;
    }
    wcpy(lroot, L"\\\\?\\");
    wcat(lroot, root);

    /* extract once; .pyx\ok is written last */
    wcpy(tmp, lroot);
    wcat(tmp, L".pyx\\ok");
    if (GetFileAttributesW(tmp) == BAD_ATTR) {
        HANDLE ok;
        make_parents(tmp);
        extract(self, offset, count, lroot);
        ok = CreateFileW(tmp, GENERIC_WRITE, 0, 0, CREATE_ALWAYS, ATTR_NORMAL, 0);
        if (ok != BAD_HANDLE) CloseHandle(ok);
    }
    CloseHandle(self);

    /* read entry script path */
    {
        HANDLE ef;
        char buf[1024];
        DWORD got = 0;
        wcpy(tmp, lroot);
        wcat(tmp, L".pyx\\entry");
        ef = CreateFileW(tmp, GENERIC_READ, SHARE_ALL, 0, OPEN_EXISTING, ATTR_NORMAL, 0);
        if (ef == BAD_HANDLE) fail(L"The bundled app has no entry script.");
        if (!ReadFile(ef, buf, sizeof(buf) - 1, &got, 0) || got == 0) fail(L"Could not read the entry script name.");
        CloseHandle(ef);
        while (got && (buf[got - 1] == '\n' || buf[got - 1] == '\r' || buf[got - 1] == ' ')) got--;
        wcpy(tmp, root);
        append_rel(tmp, buf, (int)got);
    }

    args = skip_argv0(GetCommandLineW());
    cmd = xalloc((SIZE_T)(2 * WPATH + wlen(args) + 16) * sizeof(WCHAR));
    {
        WCHAR *exe = xalloc(WPATH * sizeof(WCHAR));
        wcpy(exe, root);
#ifdef PYX_WINDOWED
        wcat(exe, L"pythonw.exe");
#else
        wcat(exe, L"python.exe");
#endif
        cmd[0] = 0;
        wcat(cmd, L"\""); wcat(cmd, exe); wcat(cmd, L"\" -E -s \"");   /* ignore PYTHONPATH / user site */
        wcat(cmd, tmp); wcat(cmd, L"\"");
        if (*args) { wcat(cmd, L" "); wcat(cmd, args); }

        SetEnvironmentVariableW(L"PYX2EXE_EXECUTABLE", self_path);
        SetConsoleCtrlHandler(0, 1);      /* let Ctrl+C reach Python, not us */

        memset(&si, 0, sizeof(si));
        si.cb = sizeof(si);
        memset(&pi, 0, sizeof(pi));
        if (!CreateProcessW(exe, cmd, 0, 0, 1, 0, 0, 0, &si, &pi))
            fail(L"Could not start the bundled Python interpreter.");
    }
    WaitForSingleObject(pi.hProcess, 0xFFFFFFFFUL);
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    ExitProcess(code);
}
