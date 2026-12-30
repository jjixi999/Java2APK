#!/usr/bin/env bash
# Cross-compiles the two Android libraries with clang (no NDK needed). Usage: build.sh <jre tar.xz>
set -euo pipefail
cd "$(dirname "$0")"
rm -rf out stub; mkdir -p out stub
J="$(dirname "$(dirname "$(readlink -f "$(which javac)")")")/include"
CF="--target=aarch64-linux-android26 -nostdlibinc -Iinc -I$J -I$J/linux -O2 -fPIC -fno-stack-protector -w"
LF="--target=aarch64-linux-android26 -shared -nostdlib -fuse-ld=lld -Wl,-z,max-page-size=16384 -Lstub"
stub() { n=$1; shift; : > stub/$n.c; for s in "$@"; do echo "void $s(void){}" >> stub/$n.c; done
  [ $n = c ] && echo 'void *stdout; void *stderr; void *stdin;' >> stub/c.c
  clang --target=aarch64-linux-android26 -nostdlib -fPIC -shared -fno-builtin -w -fuse-ld=lld -Wl,-soname,lib$n.so stub/$n.c -o stub/lib$n.so; }
stub c chdir open snprintf setvbuf calloc free exit memset memcpy memmove memchr strlen strcmp strdup read write pipe dup2 close opendir readdir closedir sigaction pthread_create pthread_detach pthread_mutex_lock pthread_mutex_unlock pthread_cond_wait pthread_cond_signal pthread_attr_init pthread_attr_setstacksize pthread_attr_destroy
stub dl dlopen dlsym dlerror
stub log __android_log_print __android_log_write
stub android ANativeWindow_release ANativeWindow_setBuffersGeometry ANativeWindow_lock ANativeWindow_unlockAndPost ANativeWindow_fromSurface
clang $CF -c bridge.c -o out/bridge.o
clang $LF -Wl,-z,defs out/bridge.o -Wl,-soname,libghidroid.so -lc -ldl -llog -landroid -o out/libghidroid.so
tar -xJf "$1" -C stub ./lib/libawt_headless.so 2>/dev/null || tar -xJf "$1" -C stub lib/libawt_headless.so
clang $CF -c xawt_stub.c -o out/xawt.o
clang $LF -Wl,--no-as-needed -Lstub/lib out/xawt.o -Wl,-soname,libawt_xawt.so -lawt_headless -lc -Wl,--allow-shlib-undefined -o out/libawt_xawt.so
rm -rf out/*.o stub
