#!/bin/sh
# Builds the two Windows x64 launcher stubs on Linux/macOS with clang + lld.
# No Windows SDK or MinGW needed: import libraries are generated from .def files.
set -e
cd "$(dirname "$0")"
OUT=../web/stub
mkdir -p build "$OUT"
llvm-dlltool -m i386:x86-64 -d kernel32.def -l build/kernel32.lib
llvm-dlltool -m i386:x86-64 -d user32.def   -l build/user32.lib
CFLAGS="--target=x86_64-pc-windows-msvc -Os -ffreestanding -fno-builtin -fno-stack-protector -mno-stack-arg-probe -fms-extensions -Wall"
LFLAGS="/nodefaultlib /entry:entry /dynamicbase /nxcompat /highentropyva /opt:ref /libpath:build kernel32.lib user32.lib"
for v in console windowed; do
  D=""; SUB=console
  if [ $v = windowed ]; then D="-DPYX_WINDOWED"; SUB=windows; fi
  clang $CFLAGS $D -c inflate.c  -o build/inflate.obj
  clang $CFLAGS $D -c launcher.c -o build/launcher-$v.obj
  lld-link /subsystem:$SUB $LFLAGS build/launcher-$v.obj build/inflate.obj /out:$OUT/launcher-$v.exe
done
ls -la $OUT
