#pragma once
#include <stdint.h>
typedef struct ANativeWindow ANativeWindow;
typedef struct ANativeWindow_Buffer { int32_t width, height, stride, format; void *bits; uint32_t reserved[6]; } ANativeWindow_Buffer;
#define WINDOW_FORMAT_RGBX_8888 2
typedef struct ARect ARect;
void ANativeWindow_release(ANativeWindow *); int32_t ANativeWindow_setBuffersGeometry(ANativeWindow *, int32_t, int32_t, int32_t);
int32_t ANativeWindow_lock(ANativeWindow *, ANativeWindow_Buffer *, ARect *); int32_t ANativeWindow_unlockAndPost(ANativeWindow *);
